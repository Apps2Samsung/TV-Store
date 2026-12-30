/* Installing, uninstalling and listing packages through samsung-tv-debloat's tv-authd broker
 * (/run/tv-auth/broker.sock, protocol v2).
 *
 * On a TV rooted with samsung-tv-debloat, tv-authd runs as root, enrolls the TV's own 10-year
 * user CAs (author in tizen-developer, distributor in tizen-public + tizen-partner), re-signs
 * unsigned or foreign-signed packages on-device with xmlsec1, and drives wascmd inside a private
 * mount namespace without /etc/release. That lets TV-Store install, update, list and remove apps
 * without Developer Mode, sdbd, Host PC IP, or Apps2Samsung certificate arming, while keeping
 * every install and removal behind tv-auth-popupd's on-screen approval prompt.
 *
 * Protocol: newline-delimited JSON over a Unix stream socket, version 2.
 * Pure Node (net, fs), ES5 for the TV's Node 4.4.3. */
'use strict';
var net = require('net');
var fs = require('fs');
var Buf = require('./compat.js');
var refusals = require('./refusal.js');

var SOCKET = process.env.A2S_TVAUTHD_SOCKET !== undefined ? process.env.A2S_TVAUTHD_SOCKET : '/run/tv-auth/broker.sock';
var MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
var LIST_TIMEOUT_MS = 15 * 1000;
var PROBE_TIMEOUT_MS = 3 * 1000;
var INSTALL_TIMEOUT_MS = 120 * 1000;
var PROMPT_MARGIN_MS = 90 * 1000;
var SEQ = 0;

function coded(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
}

function nextId(prefix) {
    return (prefix || 'tvs') + '-' + Date.now() + '-' + (++SEQ);
}

function present(sock) {
    var p = sock !== undefined ? sock : SOCKET;
    if (!p) return false;
    try { return fs.statSync(p).isSocket(); } catch (e) { return false; }
}

function decodeLog(b64) {
    if (!b64 || typeof b64 !== 'string') return '';
    try { return Buf.from(b64, 'base64').toString('utf8'); } catch (e) { return ''; }
}

function call(reqObj, timeoutMs, cb, sockPath) {
    var p = sockPath !== undefined ? sockPath : SOCKET;
    if (!p) return cb(coded('BROKER_UNAVAILABLE', 'tv-authd socket is disabled'));
    var payload = { version: 2, id: nextId(reqObj && reqObj.method ? reqObj.method.replace(/[^A-Za-z0-9]/g, '-') : 'req') };
    for (var k in reqObj) if (Object.prototype.hasOwnProperty.call(reqObj, k) && reqObj[k] !== undefined) payload[k] = reqObj[k];
    var line;
    try { line = JSON.stringify(payload) + '\n'; } catch (e) { return cb(e); }

    var done = false, chunks = [], bytes = 0, s;
    function fin(err, msg) {
        if (done) return;
        done = true;
        try { if (s) s.destroy(); } catch (e) {}
        cb(err, msg);
    }

    try { s = net.createConnection(p); } catch (e) { return fin(e); }
    s.setTimeout(timeoutMs || LIST_TIMEOUT_MS, function () {
        fin(coded('BROKER_TIMEOUT', 'tv-authd did not answer in time'));
    });
    s.on('error', function (e) { fin(e); });
    s.on('connect', function () {
        try { s.write(line); } catch (e) { fin(e); }
    });
    s.on('data', function (d) {
        if (done) return;
        bytes += d.length;
        if (bytes > MAX_RESPONSE_BYTES) return fin(coded('BROKER_ERROR', 'tv-authd response exceeded ' + MAX_RESPONSE_BYTES + ' bytes'));
        var nl = -1;
        for (var i = 0; i < d.length; i++) if (d[i] === 0x0a) { nl = i; break; }
        if (nl < 0) { chunks.push(d); return; }
        chunks.push(d.slice(0, nl));
        var text = Buffer.concat(chunks).toString('utf8');
        try { fin(null, JSON.parse(text)); }
        catch (e) { fin(coded('BROKER_ERROR', 'tv-authd returned invalid JSON: ' + e.message)); }
    });
    s.on('end', function () {
        if (done) return;
        if (!bytes) return fin(coded('BROKER_CLOSED', 'tv-authd closed the connection without answering'));
        var text = Buffer.concat(chunks).toString('utf8').trim();
        try { fin(null, JSON.parse(text)); }
        catch (e) { fin(coded('BROKER_ERROR', 'tv-authd closed the connection mid-response')); }
    });
}

function probe(cb, sockPath) {
    var p = sockPath !== undefined ? sockPath : SOCKET;
    if (!present(p)) return cb(false, 'socket not present');
    call({ method: 'pkg.list' }, PROBE_TIMEOUT_MS, function (err, res) {
        if (err) return cb(false, err.code || err.message);
        if (res && res.status === 'ok' && Array.isArray(res.packages)) return cb(true, null);
        cb(false, (res && (res.error || res.status)) || 'unexpected response');
    }, p);
}

function mapPackages(list) {
    return (Array.isArray(list) ? list : []).map(function (p) {
        var pkgid = String((p && p.pkgid) || '');
        var main = String((p && p.main_app_id) || '');
        return {
            id: main || pkgid,
            pkgid: pkgid,
            title: String((p && p.name) || pkgid),
            storeId: '',
            version: String((p && p.pkg_version) || ''),
            installed: '',
            size: 0,
            removable: p && typeof p.removable === 'boolean' ? p.removable : true,
            pkgType: String((p && p.pkg_type) || '')
        };
    }).filter(function (a) { return !!a.id; });
}

function list(all, cb, sockPath) {
    var req = all ? { method: 'pkg.list', all: true } : { method: 'pkg.list' };
    call(req, LIST_TIMEOUT_MS, function (err, res) {
        if (err) return cb(coded('NO_LISTING', 'Could not read installed apps from tv-authd (' + err.message + ').'));
        if (all && res && res.status !== 'ok' && res.error === 'malformed_request') {
            // Older tv-authd without the optional "all" field: fall back to third-party packages.
            return list(false, cb, sockPath);
        }
        if (!res || res.status !== 'ok' || !Array.isArray(res.packages)) {
            var why = (res && (res.detail || res.error)) || 'unexpected reply';
            return cb(coded('NO_LISTING', 'tv-authd did not list installed apps (' + why + ').'));
        }
        cb(null, mapPackages(res.packages));
    }, sockPath);
}

function appLabel(entry, fallback) {
    return (entry && (entry.name || entry.file || entry.packageId)) || fallback || 'This app';
}

function installError(res, entry) {
    var code = String((res && res.error) || 'install_failed');
    var detail = String((res && res.detail) || '').trim();
    var log = decodeLog(res && res.log_tail_b64);
    var name = appLabel(entry);

    if (code === 'author_mismatch_requires_reinstall') {
        return coded('CERT_MISMATCH', name + ' is already on this TV, signed with another certificate. TV suite can only update apps signed with this TV\u2019s own CA; remove the old copy first and install again.');
    }
    if (code === 'user_denied') {
        return coded('BROKER_DENIED', 'Install was denied on the TV suite approval prompt.');
    }
    if (code === 'prompt_timeout') {
        return coded('BROKER_TIMEOUT', 'The TV suite approval prompt timed out; nothing was installed.');
    }
    if (/^(ui_unavailable|approval_unavailable|ui_disconnected|approval_wait_timeout)$/.test(code)) {
        return coded('BROKER_UI_UNAVAILABLE', 'TV suite could not show the approval prompt (' + code + '). Make sure tv-auth-popupd is running.');
    }
    if (/^(install_busy|prompt_queue_full|request_already_pending)$/.test(code)) {
        return coded('BUSY', 'TV suite is already handling another package or approval request. Try again when it finishes.');
    }
    if (code === 'too_large') {
        return coded('TOO_LARGE', name + ' is larger than tv-authd\u2019s package size limit' + (detail ? ' (' + detail + ')' : '') + '.');
    }
    if (code === 'manifest_forbidden') {
        return coded('BROKER_FORBIDDEN', 'TV suite refused ' + name + (detail ? ': ' + detail : '.'));
    }
    if (code === 'install_failed' && log) {
        var failed = refusals.FAILED.exec(log);
        if (failed) {
            var r = refusals.refusal(failed[1], failed[2], entry);
            return coded(r.code, r.message);
        }
    }
    var tail = log ? log.replace(/\s+/g, ' ').trim().slice(-200) : '';
    return coded('INSTALL_FAILED', 'tv-authd could not install ' + name + ' [' + code + ']' + (detail ? ': ' + detail : '') + (tail && tail !== detail ? ' (' + tail + ')' : ''));
}

function install(pkgType, filePath, opts, cb, sockPath) {
    opts = opts || {};
    var type = pkgType === 'tpk' ? 'tpk' : 'wgt';
    var timeoutMs = opts.timeoutMs > 0 && opts.timeoutMs <= INSTALL_TIMEOUT_MS ? opts.timeoutMs : INSTALL_TIMEOUT_MS;
    call({ method: 'pkg.install', pkg_type: type, path: String(filePath), timeout_ms: timeoutMs }, timeoutMs + PROMPT_MARGIN_MS, function (err, res) {
        if (err) return cb(err);
        if (!res || res.status !== 'ok') return cb(installError(res, opts.entry));
        cb(null, {
            pkgid: res.pkgid || '',
            version: res.pkg_version || '',
            reSigned: !!res.re_signed,
            log: decodeLog(res.log_tail_b64)
        });
    }, sockPath);
}

function uninstall(pkgid, opts, cb, sockPath) {
    opts = opts || {};
    var timeoutMs = opts.timeoutMs > 0 && opts.timeoutMs <= INSTALL_TIMEOUT_MS ? opts.timeoutMs : INSTALL_TIMEOUT_MS;
    var name = opts.name || pkgid;
    call({ method: 'pkg.uninstall', pkgid: String(pkgid), timeout_ms: timeoutMs }, timeoutMs + PROMPT_MARGIN_MS, function (err, res) {
        if (err) return cb(err);
        if (res && res.status === 'ok') {
            return cb(null, { gone: true, already: false, pkgid: res.pkgid || pkgid, log: decodeLog(res.log_tail_b64) });
        }
        var code = String((res && res.error) || 'uninstall_failed');
        var detail = String((res && res.detail) || '').trim();
        if (code === 'unknown_package') return cb(null, { gone: true, already: true, pkgid: pkgid, log: '' });
        if (code === 'protected_package' || code === 'manifest_forbidden') {
            return cb(coded('TV_OWN_APP', 'TV suite keeps ' + name + ' protected and will not remove it' + (detail ? ' (' + detail + ')' : '') + '.'));
        }
        if (code === 'user_denied') return cb(coded('BROKER_DENIED', 'Removal of ' + name + ' was denied on the TV suite approval prompt.'));
        if (code === 'prompt_timeout') return cb(coded('BROKER_TIMEOUT', 'The TV suite approval prompt timed out; ' + name + ' stays on this TV.'));
        if (/^(ui_unavailable|approval_unavailable|ui_disconnected|approval_wait_timeout)$/.test(code)) {
            return cb(coded('BROKER_UI_UNAVAILABLE', 'TV suite could not show the approval prompt (' + code + ').'));
        }
        if (/^(install_busy|prompt_queue_full|request_already_pending)$/.test(code)) {
            return cb(coded('BUSY', 'TV suite is already handling another package or approval request. Try again when it finishes.'));
        }
        var log = decodeLog(res && res.log_tail_b64).replace(/\s+/g, ' ').trim().slice(-200);
        cb(coded('UNINSTALL_FAILED', 'tv-authd did not remove ' + name + ' [' + code + ']' + (detail ? ': ' + detail : '') + (log ? ' (' + log + ')' : '')));
    }, sockPath);
}

module.exports = {
    socket: SOCKET,
    present: present,
    probe: probe,
    call: call,
    list: list,
    install: install,
    uninstall: uninstall,
    mapPackages: mapPackages
};
