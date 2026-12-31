#!/usr/bin/env python3
"""A demo: Android apps on a TizenForge TV, installed from TV-Store.

This is an installer on the TV, the second kind of TV-Store plugin (docs/plugins.md, "An
installer on the TV"). It is not part of TV-Store and not part of TizenForge. It shows how little
it takes to put a project that can install on the TV behind TV-Store's installer protocol.

What it does, as root, on a TV that was set up with TizenForge (root, System and its root helpers):

  .apk         handed to TizenForge System, which makes a Tizen package of the Android app, signs
               it with the keys on the TV and installs it. This goes through System's "request of
               root" (TizenForge/system, docs/android-apps.md): the APK in <data>/root/<nonce>/,
               a file <data>/install.request that root owns, and the answer read from <data>/install.
  .wgt, .tpk   signed by TV-Store with the certificates the TV was armed with, and installed here
               with the TV's own package tool, /usr/bin/pkgcmd. No Developer Mode and no sdbd.
  uninstall    pkgcmd -u.

Start it over TizenForge's root SSH, which brings Python 3:

  ssh root@<TV> python3 /path/to/installer.py

Then open TV-Store, Settings, Plugins: "TizenForge demo" stands under "Installer on this TV".
Turn it on, and http://<TV>:8077/upload takes an .apk.

It was written from TizenForge's documentation and source and has run against stand-ins for
pkgcmd and TizenForge System only (test/demo-tizenforge.test.js). No TV has run it.

Python 3 standard library only.
"""
import hashlib
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time

PROTOCOL = 1
SOCKET = os.environ.get('TVSTORE_INSTALLER_SOCKET', '/run/tv-store/installer.sock')
SYSTEM = os.environ.get('TF_SYSTEM_PACKAGE', 'io.github.tizenforge.system')
PKGCMD = os.environ.get('TF_PKGCMD', '/usr/bin/pkgcmd')
APP_LAUNCHER = os.environ.get('TF_APP_LAUNCHER', 'app_launcher')
CHSMACK = os.environ.get('TF_CHSMACK', 'chsmack')
# Packages this demo never removes: TizenForge's own, which it stands on.
KEEP = os.environ.get('TF_KEEP_PREFIX', 'io.github.tizenforge.')
SAFE_ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$')
WAIT_MS = 10 * 60 * 1000


def system_data():
    """The data folder of TizenForge System, or None when it is not on this TV."""
    named = os.environ.get('TF_SYSTEM_DATA')
    places = [named] if named else ['/home/owner/apps_rw/%s/data' % SYSTEM, '/opt/usr/home/owner/apps_rw/%s/data' % SYSTEM]
    for place in places:
        if os.path.isdir(place):
            return place
    return None


class Refusal(Exception):
    """A no, with a code of TV-Store's installer protocol and a sentence for the person at the TV."""

    def __init__(self, code, message, log=''):
        Exception.__init__(self, message)
        self.code, self.log = code, log


def hello():
    types = ['wgt', 'tpk'] + (['apk'] if system_data() else [])
    return {
        'id': 'tizenforge-demo',
        'name': 'TizenForge demo',
        'by': 'Apps2Samsung, as a demo',
        'version': '0.1.0',
        'about': 'Installs Android apps through TizenForge System, and Tizen packages with the TV\u2019s own package tool.',
        # It signs no Tizen package: TV-Store signs a .wgt or .tpk first. An .apk comes as it is
        # either way, and TizenForge signs the package it makes of it.
        'signs': False,
        'prompts': False,
        'types': types,
        'methods': ['install', 'uninstall'],
        'waitMs': WAIT_MS,
    }


# ---- the TV's package tool ---------------------------------------------------------------------------
def pkgcmd(args, package, wait):
    """Runs pkgcmd and reads its result for `package` from lines like
    `__return_cb req_id[1] pkg_type[tpk] pkgid[a.b] key[end] val[ok]`. Returns its output."""
    try:
        done = subprocess.run([PKGCMD] + args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=wait)
    except subprocess.TimeoutExpired:
        raise Refusal('FAILED', 'the TV\u2019s package tool gave no result within %d s' % wait)
    except OSError as e:
        raise Refusal('FAILED', 'the TV\u2019s package tool could not be started (%s)' % e)
    text = done.stdout.decode('utf-8', 'replace')
    end, error = None, None
    for line in text.splitlines():
        found = dict(re.findall(r' (\w+)\[([^\]]*)\]', ' ' + line))
        if package and found.get('pkgid') != package:
            continue
        if found.get('key') == 'end':
            end = found.get('val')
        if found.get('key') == 'error':
            error = found.get('val')
    if error is not None:
        raise Refusal('FAILED', 'the TV refused the package (error %s)' % error, text)
    if end != 'ok' or done.returncode != 0:
        raise Refusal('FAILED', 'the TV\u2019s package tool ended with %s' % (end or 'no result'), text)
    return text


def install_tizen(q):
    if q.get('signed') is not True:
        raise Refusal('REFUSED', 'this demo signs no Tizen package: TV-Store signs it first, with the certificates the TV was armed with')
    package = q.get('package') or ''
    if not SAFE_ID.match(package):
        raise Refusal('REFUSED', 'the request names no package id')
    text = pkgcmd(['-i', '-t', q['type'], '-p', q['path']], package, q['wait'])
    return {'package': package, 'version': q.get('version') or '', 'signed': False, 'log': tail(text)}


def uninstall(q):
    package = q.get('package') or ''
    if not SAFE_ID.match(package):
        raise Refusal('REFUSED', 'the request names no package id')
    if package.startswith(KEEP):
        raise Refusal('TV_OWN_APP', 'this demo stands on TizenForge and does not remove its packages')
    text = pkgcmd(['-u', '-n', package], package, q['wait'])
    return {'log': tail(text)}


# ---- an Android app, through TizenForge System ---------------------------------------------------------
# What TizenForge System says went wrong, in the codes of TV-Store's protocol.
APK_ERRORS = {
    'cancelled': ('DENIED', ''),
    'other-signer': ('CERT_MISMATCH', 'the app on this TV was signed by another Android developer key'),
    'downgrade': ('REFUSED', 'the app on this TV is newer than this file'),
    'managed': ('REFUSED', 'another package on this TV holds the same Android app'),
    'incompatible': ('REFUSED', 'the app needs a newer Android or another processor than this TV has'),
    'too-large': ('TOO_LARGE', ''),
    'signature': ('REFUSED', 'the APK\u2019s signature is not valid'),
    'damaged': ('REFUSED', 'the APK is damaged'),
    'unsupported': ('REFUSED', 'this kind of APK is not supported; an app that comes in split files needs all of them'),
    'no-space': ('FAILED', 'the TV has no room left'),
    'no-runtime': ('REFUSED', 'the Android runtime of TizenForge is not on this TV'),
    'no-key': ('REFUSED', 'TizenForge has no signing key on this TV'),
    'no-root': ('FAILED', 'TizenForge System has no root helpers on this TV'),
    'unavailable': ('FAILED', 'TizenForge System\u2019s installer did not start or ended without a result'),
}


def read_state(data):
    """<data>/install: the job, the phase, the percent, the Tizen package, the label, the action, the
    Android package, the version, the caller, the error and the detail, one per line."""
    try:
        with open(os.path.join(data, 'install'), encoding='utf-8', errors='replace') as f:
            lines = f.read().split('\n')
    except OSError:
        return None
    if len(lines) < 11:
        return None
    keys = ['job', 'phase', 'percent', 'package', 'label', 'action', 'name', 'version', 'caller', 'error', 'detail']
    return dict(zip(keys, lines))


def install_apk(q):
    data = system_data()
    if not data:
        raise Refusal('REFUSED', 'TizenForge System is not on this TV')
    request = os.path.join(data, 'install.request')
    if os.path.exists(request):
        raise Refusal('BUSY', 'TizenForge System still has an install waiting')
    nonce = int(time.time() * 1000)
    folder = os.path.join(data, 'root', str(nonce))
    try:
        os.makedirs(os.path.join(data, 'root'), mode=0o700, exist_ok=True)
        os.mkdir(folder, 0o700)
        apk = os.path.join(folder, 'base.apk')
        digest = hashlib.sha256()
        with open(q['path'], 'rb') as src, open(os.open(apk, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as dst:
            for block in iter(lambda: src.read(1 << 20), b''):
                digest.update(block)
                dst.write(block)
        # The request: root owns it, System's own Smack label is on it, and it is renamed into place.
        new = request + '.new'
        with open(os.open(new, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644), 'w', encoding='utf-8') as f:
            f.write('tizenforge-install 1\nnonce %d\napk %s %s\n' % (nonce, apk, digest.hexdigest()))
        os.chmod(new, 0o644)
        label = subprocess.run([CHSMACK, '-a', 'User::Pkg::' + SYSTEM, new], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        if label.returncode != 0:
            raise Refusal('FAILED', 'the request for TizenForge System could not be labelled (%s)' % tail(label.stdout.decode('utf-8', 'replace')))
        os.rename(new, request)
        subprocess.run([APP_LAUNCHER, '-s', SYSTEM], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        caller, until = 'root:%d' % nonce, time.time() + q['wait']
        while time.time() < until:
            state = read_state(data)
            if state and state['caller'] == caller and state['phase'] in ('done', 'failed'):
                break
            time.sleep(0.5)
        else:
            raise Refusal('FAILED', 'TizenForge System gave no result within %d s' % q['wait'])
        if state['phase'] == 'done':
            return {'package': state['package'], 'version': state['version'], 'signed': True,
                    'log': 'TizenForge System installed %s as %s' % (state['label'] or state['name'], state['package'])}
        code, why = APK_ERRORS.get(state['error'], ('FAILED', ''))
        said = why or state['error']
        raise Refusal(code, 'TizenForge System did not install it: %s%s' % (said, ' (%s)' % state['detail'] if state['detail'] else ''))
    except OSError as e:
        raise Refusal('FAILED', 'the Android app could not be handed to TizenForge System (%s)' % e)
    finally:
        shutil.rmtree(folder, ignore_errors=True)
        try:
            os.unlink(request + '.new')
        except OSError:
            pass


# ---- TV-Store's installer protocol: one line of JSON in, one line back --------------------------------
def tail(text):
    return ' '.join(str(text).split())[-400:]


BUSY = threading.Lock()


def answer(q):
    if not isinstance(q, dict) or q.get('tvstore') != PROTOCOL:
        return {'ok': False, 'code': 'FAILED', 'message': 'this installer speaks version %d of the TV-Store installer protocol' % PROTOCOL}
    method = q.get('method')
    if method == 'hello':
        return dict(hello(), ok=True)
    if method not in ('install', 'uninstall'):
        return {'ok': False, 'code': 'FAILED', 'message': 'this installer does not know "%s"' % method}
    wait = q.get('waitMs')
    q['wait'] = max(30, min(WAIT_MS, wait if isinstance(wait, (int, float)) else WAIT_MS) // 1000)
    # One change to the TV at a time, like the TV's own installer.
    if not BUSY.acquire(blocking=False):
        return {'ok': False, 'code': 'BUSY', 'message': ''}
    try:
        if method == 'uninstall':
            return dict(uninstall(q), ok=True)
        if q.get('type') not in hello()['types'] or not isinstance(q.get('path'), str) or not os.path.isfile(q['path']):
            raise Refusal('REFUSED', 'no such package, or a kind this installer does not take')
        return dict(install_apk(q) if q['type'] == 'apk' else install_tizen(q), ok=True)
    except Refusal as e:
        return {'ok': False, 'code': e.code, 'message': str(e), 'log': tail(e.log)}
    finally:
        BUSY.release()


def serve_one(conn):
    try:
        conn.settimeout(10)
        text = b''
        while b'\n' not in text and len(text) < 65536:
            block = conn.recv(4096)
            if not block:
                break
            text += block
        conn.settimeout(None)
        try:
            q = json.loads(text.split(b'\n')[0].decode('utf-8'))
        except ValueError:
            q = None
        out = answer(q)
        out['tvstore'] = PROTOCOL
        conn.sendall((json.dumps(out) + '\n').encode('utf-8'))
    except OSError:
        pass
    finally:
        try:
            conn.close()
        except OSError:
            pass


def main():
    # TV-Store only takes the socket when root owns it, and only root can install.
    if os.geteuid() != 0 and not os.environ.get('TVSTORE_DEMO_NOT_ROOT'):
        sys.exit('this installer must run as root: start it over TizenForge\u2019s root SSH')
    folder = os.path.dirname(SOCKET)
    os.makedirs(folder, mode=0o755, exist_ok=True)
    try:
        os.unlink(SOCKET)
    except OSError:
        pass
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(SOCKET)
    os.chmod(SOCKET, 0o666)   # TV-Store's service is not root: it must be allowed to connect
    server.listen(8)
    print('%s listens on %s, takes %s' % (hello()['name'], SOCKET, ', '.join(hello()['types'])), flush=True)
    while True:
        conn, _ = server.accept()
        threading.Thread(target=serve_one, args=(conn,), daemon=True).start()


if __name__ == '__main__':
    main()
