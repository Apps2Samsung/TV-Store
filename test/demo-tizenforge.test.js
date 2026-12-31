/* Android apps through an installer on the TV (0.3.81), with the demo of demos/tizenforge-installer:
 * the real service, the demo installer in Python 3, and stand-ins for the three things the demo
 * drives on a TizenForge TV (pkgcmd, chsmack and TizenForge System behind app_launcher).
 *   - the demo says what it takes: Tizen packages signed by TV-Store, and Android apps as they are;
 *   - an .apk is taken by the upload page only while such an installer is on, and is refused with
 *     a sentence otherwise;
 *   - it goes to the installer as it was sent; the demo hands it to TizenForge System the way that
 *     project documents (the file root owns, the label, the hash), and the package id TizenForge
 *     gave the app comes back; a no from TizenForge comes back in TV-Store's codes;
 *   - a .wgt is signed here and installed with pkgcmd; a removal is pkgcmd -u, never for
 *     TizenForge's own packages;
 *   - the page: an Android app that was sent in has a sheet of its own, with no certificate asked.
 * Without python3 on this machine the test says so and passes: the demo is not part of TV-Store. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), cp = require('child_process');
var zip = require('../tizen-app/service/zip.js');
var Buf = require('../tizen-app/service/compat.js');
var installerplugin = require('../tizen-app/service/installerplugin.js');
var harness = require('./page-harness.js');

var py = cp.spawnSync('python3', ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 5) else 1)']);
if (py.error || py.status !== 0) { console.log('PASS (skipped: no python3 here to run the demo installer)'); process.exit(0); }

var F = path.join(__dirname, 'fixtures');
function pem(n) { return fs.readFileSync(path.join(F, n), 'utf8'); }
var PUB = { name: 'PC - Public', authorKeyPem: pem('author.key'), authorCertPem: pem('author.crt'), distributorKeyPem: pem('public-distributor.key'), distributorCertPem: pem('public-distributor.crt') };

var dir = path.join(os.tmpdir(), 'a2s-tfdemo-' + process.pid + '-' + Date.now()); fs.mkdirSync(dir);
var sock = path.join(dir, 'installer.sock'), data = path.join(dir, 'sysdata'), fake = path.join(dir, 'fake');
fs.mkdirSync(data); fs.mkdirSync(fake);
function tool(name, body) { var f = path.join(fake, name); fs.writeFileSync(f, '#!/bin/sh\n' + body); fs.chmodSync(f, 493); return f; }
// pkgcmd: says what it was asked, a line about another package, then the result for the one in "pkgid".
var PKGCMD = tool('pkgcmd', 'echo "$@" >> "' + fake + '/pkgcmd.log"\nid=$(cat "' + fake + '/pkgid")\necho "__return_cb req_id[1] pkg_type[tpk] pkgid[some.other] key[end] val[fail]"\n'
    + 'echo "__return_cb req_id[1] pkg_type[tpk] pkgid[$id] key[install_percent] val[60]"\nif [ -f "' + fake + '/error" ]; then echo "__return_cb req_id[1] pkg_type[tpk] pkgid[$id] key[error] val[$(cat "' + fake + '/error")]"; echo "__return_cb req_id[1] pkg_type[tpk] pkgid[$id] key[end] val[fail]"; exit 1; fi\n'
    + 'echo "__return_cb req_id[1] pkg_type[tpk] pkgid[$id] key[end] val[ok]"\n');
var CHSMACK = tool('chsmack', 'echo "$@" >> "' + fake + '/chsmack.log"\n');
// TizenForge System: takes the request of root, checks the hash it names, and writes its state.
var LAUNCHER = tool('app_launcher', 'r="' + data + '/install.request"\n[ -f "$r" ] || exit 0\necho "$@" >> "' + fake + '/launcher.log"\ncp "$r" "' + fake + '/last.request"\n'
    + 'nonce=$(sed -n "s/^nonce //p" "$r")\napk=$(sed -n "s/^apk \\([^ ]*\\) .*/\\1/p" "$r")\nwant=$(sed -n "s/^apk [^ ]* //p" "$r")\ngot=$(sha256sum "$apk" | cut -d" " -f1)\nrm -f "$r"\n'
    + 'if [ "$want" != "$got" ]; then err=changed; elif [ -f "' + fake + '/apkerror" ]; then err=$(cat "' + fake + '/apkerror"); else err=; fi\n'
    + 'if [ -n "$err" ]; then printf "7\\nfailed\\n0\\n\\n\\ninstall\\norg.demo.app\\n\\nroot:$nonce\\n$err\\n\\n" > "' + data + '/install"; else printf "7\\ndone\\n100\\norg.tfapk.demo\\nDemo App\\ninstall\\norg.demo.app\\n4.2\\nroot:$nonce\\n\\n\\n" > "' + data + '/install"; fi\n');

var wgt = zip.write([
    { name: 'index.html', data: Buf.from('<html></html>') },
    { name: 'config.xml', data: Buf.from('<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" version="1.2.3"><name>ProbeWgt</name><tizen:application id="A2SProbe01.Probe" package="A2SProbe01" required_version="3.0"/></widget>') }
]);
var apk = zip.write([{ name: 'AndroidManifest.xml', data: Buf.from('binary xml') }, { name: 'classes.dex', data: Buf.from('dex') }]);
var notApk = zip.write([{ name: 'readme.txt', data: Buf.from('no manifest') }]);

var child = null, demo = null, stderr = '', demoSaid = '';
function stop() { clearTimeout(WD); [child, demo].forEach(function (c) { if (c) { try { c.kill(); } catch (e) {} } }); child = demo = null; }
function fail(m) { stop(); console.error('FAIL: ' + m + (stderr ? '\n' + stderr : '') + (demoSaid ? '\ndemo: ' + demoSaid : '')); process.exit(1); }
var WD = setTimeout(function () { fail('watchdog (60 s)'); }, 60000);
process.on('exit', stop);
function read(f) { try { return fs.readFileSync(path.join(fake, f), 'utf8'); } catch (e) { return ''; } }
function put(f, text) { if (text === null) { try { fs.unlinkSync(path.join(fake, f)); } catch (e) {} } else fs.writeFileSync(path.join(fake, f), text); }

function call(method, p, body, cb) {
    var headers = {};
    if (body !== null && body !== undefined) { headers['Content-Length'] = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body); headers['Content-Type'] = Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json'; }
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, headers: headers }, function (res) {
        var b = ''; res.on('data', function (d) { b += d; });
        res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j, b); });
    });
    req.on('error', cb);
    if (body !== null && body !== undefined) req.write(body);
    req.end();
}
function token() { return fs.readFileSync(path.join(dir, '.a2s-upload-token'), 'utf8').trim(); }
function upload(name, buf, cb) { call('PUT', '/upload?name=' + encodeURIComponent(name), buf, function (e, code, j) { if (e) fail('upload ' + name + ': ' + e.message); cb(code, j); }); }
function send(name, buf, cb) {
    upload(name, buf, function (code, j) {
        if (code !== 200 || !j || !j.ok) fail('upload ' + name + ': ' + code + ' ' + JSON.stringify(j));
        call('POST', '/install', JSON.stringify({ upload: j.upload.id, token: token(), installed: false }), function (e2, code2, j2) {
            if (e2 || code2 !== 200 || !j2) fail('install ' + name + ': ' + (e2 ? e2.message : code2));
            cb(j2, j.upload);
        });
    });
}
function turn(on, cb) { call('POST', '/plugins/installer', JSON.stringify({ enabled: on, token: token() }), function (e, code, j) { if (e || !j || !j.ok) fail('turning the installer ' + (on ? 'on' : 'off') + ': ' + JSON.stringify(j)); cb(j.installerPlugin); }); }

// ---- the demo, then the service -----------------------------------------------------------------
demo = cp.spawn('python3', [path.join(__dirname, '..', 'demos', 'tizenforge-installer', 'installer.py')], {
    env: { PATH: process.env.PATH, TVSTORE_INSTALLER_SOCKET: sock, TVSTORE_DEMO_NOT_ROOT: '1', TF_SYSTEM_DATA: data, TF_PKGCMD: PKGCMD, TF_APP_LAUNCHER: LAUNCHER, TF_CHSMACK: CHSMACK },
    stdio: ['ignore', 'pipe', 'pipe']
});
demo.stdout.on('data', function (d) { demoSaid += d; }); demo.stderr.on('data', function (d) { demoSaid += d; });
var waited = 0;
(function up() {
    if (!fs.existsSync(sock)) { if (++waited > 100) fail('the demo installer never opened its socket'); return setTimeout(up, 50); }
    installerplugin.hello(function (err, info) {
        if (err) fail('the demo\'s hello: ' + err.message);
        if (info.id !== 'tizenforge-demo' || info.signs || info.prompts || info.types.join() !== 'wgt,tpk,apk' || info.methods.join() !== 'install,uninstall') fail('what the demo says it does: ' + JSON.stringify(info));
        service();
    }, sock);
})();

function service() {
    child = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], {
        env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH, A2S_SDB_PORT: '26187', A2S_PACKAGE_ID: 'A2STVStore', A2S_INSTALLER_SOCKET: sock },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    child.stderr.on('data', function (d) { stderr += d; });
    var tries = 0;
    (function waitUp() {
        call('GET', '/ping', null, function (e, code, j) {
            if (e || code !== 200 || !j) { if (++tries > 100) fail('the service never answered /ping'); return setTimeout(waitUp, 100); }
            if (!j.installerPlugin.present || j.installerPlugin.on || j.installerPlugin.types.indexOf('apk') < 0) fail('/ping lists the demo, off: ' + JSON.stringify(j.installerPlugin));
            // Off: an Android app is not taken at all.
            upload('Demo.apk', apk, function (code2, j2) {
                if (code2 !== 400 || !j2 || j2.error.indexOf('no installer turned on that takes Android apps') < 0) fail('an .apk without an installer for it is refused with why: ' + code2 + ' ' + JSON.stringify(j2));
                call('POST', '/cert', JSON.stringify({ certificates: [PUB] }), function (e3, c3, j3) {
                    if (e3 || !j3 || !j3.ok) fail('arming: ' + JSON.stringify(j3));
                    turn(true, androidApp);
                });
            });
        });
    })();
}

function androidApp() {
    call('GET', '/upload', null, function (e, code, j, html) {
        if (html.indexOf('.wgt,.tpk,.apk') < 0 || html.indexOf('installed by TizenForge demo') < 0) fail('the upload page offers .apk while the installer is on');
        upload('NotAnApp.apk', notApk, function (code0, j0) {
            if (code0 !== 400 || j0.error.indexOf('AndroidManifest.xml') < 0) fail('a zip without a manifest is no Android app: ' + JSON.stringify(j0));
            send('Demo App.apk', apk, function (r, up) {
                if (up.ids.kind !== 'apk' || up.ids.name !== 'Demo App') fail('how an .apk waits on the TV: ' + JSON.stringify(up));
                if (!r.ok || r.result.via !== 'plugin' || r.result.plugin !== 'tizenforge-demo' || r.result.packageId !== 'org.tfapk.demo' || r.result.version !== '4.2') fail('an Android app through the demo: ' + JSON.stringify(r));
                var req = read('last.request').split('\n');
                if (req[0] !== 'tizenforge-install 1' || !/^nonce \d+$/.test(req[1]) || !/^apk \S+\/root\/\d+\/base\.apk [0-9a-f]{64}$/.test(req[2])) fail('the request TizenForge System got: ' + JSON.stringify(req));
                if (read('chsmack.log').indexOf('-a User::Pkg::io.github.tizenforge.system ') < 0) fail('the request carries System\'s label: ' + read('chsmack.log'));
                if (read('launcher.log').indexOf('-s io.github.tizenforge.system') < 0) fail('System is started for the request: ' + read('launcher.log'));
                if (fs.readdirSync(path.join(data, 'root')).length) fail('the copy of the APK is cleared afterwards');
                if (read('pkgcmd.log')) fail('an Android app does not go to pkgcmd');
                put('apkerror', 'other-signer');
                send('Demo App.apk', apk, function (r2) {
                    if (r2.ok || r2.code !== 'CERT_MISMATCH' || r2.error.indexOf('another Android developer key') < 0) fail('TizenForge\'s other-signer: ' + JSON.stringify(r2));
                    put('apkerror', 'cancelled');
                    send('Demo App.apk', apk, function (r3) {
                        if (r3.ok || r3.code !== 'INSTALLER_DENIED') fail('TizenForge\'s cancelled: ' + JSON.stringify(r3));
                        put('apkerror', null);
                        tizenPackage();
                    });
                });
            });
        });
    });
}

function tizenPackage() {
    put('pkgid', 'A2SProbe01');
    send('Probe.wgt', wgt, function (r) {
        var asked = read('pkgcmd.log').trim().split('\n');
        if (!r.ok || r.result.via !== 'plugin' || r.result.certificate !== 'PC - Public') fail('a .wgt, signed here, through the demo: ' + JSON.stringify(r));
        if (asked.length !== 1 || !/^-i -t wgt -p \S+\.signed\.wgt$/.test(asked[0])) fail('what pkgcmd was asked: ' + JSON.stringify(asked));
        put('error', '-12');
        send('Probe.wgt', wgt, function (r2) {
            if (r2.ok || r2.code !== 'INSTALL_FAILED' || r2.error.indexOf('error -12') < 0) fail('a refusal of pkgcmd: ' + JSON.stringify(r2));
            put('error', null); put('pkgcmd.log', '');
            call('POST', '/uninstall', JSON.stringify({ token: token(), id: 'A2SProbe01.Probe' }), function (e, code, j) {
                if (!j || !j.ok || read('pkgcmd.log').trim() !== '-u -n A2SProbe01') fail('a removal is pkgcmd -u with the package id: ' + JSON.stringify(j) + ' ' + read('pkgcmd.log'));
                call('POST', '/uninstall', JSON.stringify({ token: token(), id: 'io.github.tizenforge.launcher' }), function (e2, code2, j2) {
                    if (!j2 || j2.ok || j2.code !== 'TV_OWN_APP') fail('TizenForge\'s own packages stay: ' + JSON.stringify(j2));
                    turn(false, function () {
                        upload('Demo.apk', apk, function (code3) {
                            if (code3 !== 400) fail('turned off, an .apk is not taken again');
                            stop();
                            setTimeout(pages, 300);
                        });
                    });
                });
            });
        });
    });
}

// ---- the page: an Android app that was sent in ---------------------------------------------------
function plug(on) { return { present: true, on: on, error: null, socket: '/run/tv-store/installer.sock', id: 'tizenforge-demo', name: 'TizenForge demo', by: 'A demo', version: '0.1.0', about: '', signs: false, levels: [], prompts: false, types: ['wgt', 'tpk', 'apk'], methods: ['install', 'uninstall'], maxBytes: 0, ownCopy: null }; }
function open(on, then) {
    var p = harness.page({ catalog: { schemaVersion: 1, providers: [] }, installed: {},
        answer: function (m, pth) {
            // No certificates on this TV: an Android app needs none.
            if (pth === '/ping') return { ok: true, certReady: false, certificates: [], browser: { enabled: true }, sourceOf: {}, remembered: {}, userSettings: {}, installerPlugin: plug(on) };
            if (pth === '/uploads') return { ok: true, pending: { id: 'up1', name: 'Demo App.apk', size: 26214400, sha256: new Array(65).join('c'), from: '192.168.1.20', at: '2026-12-31T10:00:00.000Z', ids: { kind: 'apk', appId: '', packageId: '', name: 'Demo App', version: '' }, usb: false } };
            return null;
        } });
    p.settle(function () { p.tick(function () { p.settle(function () { then(p); }); }); });
}
function pages() {
    open(true, function (p) {
        var h = p.html('sheet');
        if (h.indexOf('An Android app arrived') < 0 || h.indexOf('Android app</span>') < 0 || h.indexOf('TizenForge demo makes a Tizen package of this Android app') < 0) fail('the sheet of an Android app: ' + h.slice(0, 700));
        if (h.indexOf('Not armed yet') >= 0 || h.indexOf('certificate') >= 0) fail('an Android app asks for no certificate');
        p.press('', { 'data-act': 'upinstall', 'data-k': 'upinstall' });
        p.settle(function () {
            if (p.installs.length !== 1 || p.installs[0].upload !== 'up1') fail('Install sends the upload to the service: ' + JSON.stringify(p.installs));
            open(false, function (q) {
                var g = q.html('sheet');
                if (g.indexOf('TV-Store does not install Android apps by itself') < 0 || g.indexOf('turned off: its switch is under Settings, Plugins') < 0 || g.indexOf('data-act="upinstall" disabled') < 0) fail('with the installer off the sheet says what is missing: ' + g.slice(0, 900));
                clearTimeout(WD);
                console.log('PASS');
                console.log('  the demo installer: Tizen packages signed here go to pkgcmd, Android apps to TizenForge System');
                console.log('  an .apk is taken only while an installer for it is on; TizenForge\'s package id and its refusals come back');
                console.log('  the page: an Android app has its own sheet and needs no certificate');
                process.exit(0);
            });
        });
    });
}
