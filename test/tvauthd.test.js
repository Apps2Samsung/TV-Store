/* TV-Store integrated with samsung-tv-debloat's tv-authd Unix socket broker:
 * - detects tv-authd on /ping without Apps2Samsung certificates or sdbd;
 * - lists apps via pkg.list { all: true } (with fallback when an older broker rejects "all");
 * - installs .wgt and .tpk packages via pkg.install with the true pkg_type, no local signing;
 * - maps author_mismatch_requires_reinstall -> CERT_MISMATCH and supports replace: true;
 * - maps user_denied, prompt_timeout, too_large, manifest_forbidden, protected_package;
 * - uninstalls by app id or package id, always sending pkgid to tv-authd;
 * - UI treats tv-authd as armed with Partner support, renders the TV suite Hub card, and pauses
 *   unattended auto-updates. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http'), cp = require('child_process');
var zip = require('../tizen-app/service/zip.js');
var Buf = require('../tizen-app/service/compat.js');
var tvauthd = require('../tizen-app/service/tvauthd.js');
var harness = require('./page-harness.js');

function fail(m) { stop(); console.error('FAIL: ' + m); process.exit(1); }
var dir = path.join(os.tmpdir(), 'a2s-tvauthd-' + process.pid + '-' + Date.now()); fs.mkdirSync(dir);
var sock = path.join(dir, 'broker.sock');
var wgt = zip.write([
    { name: 'index.html', data: Buf.from('<html></html>') },
    { name: 'config.xml', data: Buf.from('<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" version="1.2.3"><name>ProbeWgt</name><tizen:application id="A2SProbe01.Probe" package="A2SProbe01" required_version="3.0"/></widget>') }
]);
var tpk = zip.write([
    { name: 'bin/probe', data: Buf.from('elf') },
    { name: 'tizen-manifest.xml', data: Buf.from('<manifest xmlns="http://tizen.org/ns/packages" package="org.example.probe" version="2.0.0" api-version="5.5"><label>ProbeTpk</label><ui-application appid="org.example.probe"/></manifest>') }
]);

var brokerReqs = [];
var installed = [
    { pkgid: 'A2STVStore', name: 'TV-Store', pkg_version: '0.3.72', pkg_type: 'wgt', main_app_id: 'A2STVStore.Store', removable: true },
    { pkgid: 'I2UuTnjfeL', name: 'AquaPlay', pkg_version: '1.0.0', pkg_type: 'wgt', main_app_id: 'I2UuTnjfeL.AquaPlay', removable: true },
    { pkgid: '9Ur5IzDKqV', name: 'YouTube', pkg_version: '2.0.0', pkg_type: 'wgt', main_app_id: '9Ur5IzDKqV.TizenYouTube', removable: false },
    { pkgid: 'org.tvauth.ui', name: 'TV suite', pkg_version: '0.1.0', pkg_type: 'tpk', main_app_id: 'org.tvauth.ui', removable: false }
];
var nextInstallReply = null;
var nextUninstallReply = null;
var rejectAllFlag = false;

var server = net.createServer(function (conn) {
    var buf = '';
    conn.on('data', function (d) {
        buf += d.toString('utf8');
        var nl = buf.indexOf('\n');
        if (nl < 0) return;
        var req = JSON.parse(buf.slice(0, nl));
        brokerReqs.push(req);
        var res = handle(req);
        conn.end(JSON.stringify(res) + '\n');
    });
});

function handle(req) {
    if (req.version !== 2) return { version: 2, id: req.id || '', status: 'error', error: 'unsupported_version' };
    if (req.method === 'pkg.list') {
        if (req.all && rejectAllFlag) return { version: 2, id: req.id, status: 'error', error: 'malformed_request' };
        var list = req.all ? installed : installed.filter(function (p) { return p.removable; });
        return { version: 2, id: req.id, status: 'ok', packages: list };
    }
    if (req.method === 'pkg.install') {
        if (nextInstallReply) { var r = nextInstallReply(req); nextInstallReply = null; return r; }
        if (!fs.existsSync(req.path)) return { version: 2, id: req.id, status: 'denied', error: 'invalid_path' };
        var id = req.pkg_type === 'tpk' ? 'org.example.probe' : 'A2SProbe01';
        var ver = req.pkg_type === 'tpk' ? '2.0.0' : '1.2.3';
        return { version: 2, id: req.id, status: 'ok', pkgid: id, pkg_version: ver, re_signed: true, log_tail_b64: Buf.from('install completed\n').toString('base64') };
    }
    if (req.method === 'pkg.uninstall') {
        if (nextUninstallReply) { var ur = nextUninstallReply(req); nextUninstallReply = null; return ur; }
        if (req.pkgid === '9Ur5IzDKqV' || req.pkgid === 'org.tvauth.ui') {
            return { version: 2, id: req.id, status: 'denied', error: 'protected_package', detail: 'only user-installed packages can be removed' };
        }
        var idx = -1;
        for (var i = 0; i < installed.length; i++) if (installed[i].pkgid === req.pkgid) idx = i;
        if (idx < 0) return { version: 2, id: req.id, status: 'error', error: 'unknown_package' };
        installed.splice(idx, 1);
        return { version: 2, id: req.id, status: 'ok', pkgid: req.pkgid, log_tail_b64: Buf.from('uninstall completed\n').toString('base64') };
    }
    return { version: 2, id: req.id, status: 'error', error: 'unsupported_method' };
}

var child = null, stderr = '';
var WD = setTimeout(function () { fail('watchdog (40 s)' + (stderr ? '\n' + stderr : '')); }, 40000);
function stop() {
    clearTimeout(WD);
    if (child) { try { child.kill(); } catch (e) {} child = null; }
    try { server.close(); } catch (e) {}
    try { fs.unlinkSync(sock); } catch (e) {}
}
process.on('exit', stop);

server.listen(sock, function () {
    child = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], {
        env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH, A2S_SDB_PORT: '26199', A2S_PACKAGE_ID: 'A2STVStore', A2S_TVAUTHD_SOCKET: sock },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    child.stderr.on('data', function (d) { stderr += d; });
    var tries = 0;
    (function waitUp() {
        call('GET', '/ping', null, function (e, code, j) {
            if (e || code !== 200 || !j) { if (++tries > 100 || child.exitCode !== null) fail('service never answered /ping' + (stderr ? '\n' + stderr : '')); return setTimeout(waitUp, 100); }
            run(j);
        });
    })();
});

function call(method, p, data, cb) {
    var headers = {};
    if (data !== null && data !== undefined) {
        headers['Content-Length'] = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(data);
        headers['Content-Type'] = Buffer.isBuffer(data) ? 'application/octet-stream' : 'application/json';
    }
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, headers: headers }, function (res) {
        var b = ''; res.on('data', function (d) { b += d; });
        res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j, b); });
    });
    req.on('error', cb);
    if (data !== null && data !== undefined) req.write(data);
    req.end();
}
function token() { return fs.readFileSync(path.join(dir, '.a2s-upload-token'), 'utf8').trim(); }
function uploadAndInstall(name, pkgBuf, extra, cb) {
    call('PUT', '/upload?name=' + encodeURIComponent(name), pkgBuf, function (e, code, j) {
        if (e || code !== 200 || !j || !j.ok) fail('upload ' + name + ': ' + code + ' ' + JSON.stringify(j));
        var body = { upload: j.upload.id, token: token(), installed: false };
        Object.keys(extra || {}).forEach(function (k) { body[k] = extra[k]; });
        call('POST', '/install', JSON.stringify(body), function (e2, code2, j2) {
            if (e2 || code2 !== 200 || !j2) fail('install ' + name + ': ' + (e2 ? e2.message : code2));
            cb(j2);
        });
    });
}

function run(ping) {
    if (!ping.broker || !ping.broker.available || ping.broker.kind !== 'tv-authd') fail('/ping must report tv-authd broker available: ' + JSON.stringify(ping.broker));
    if (ping.certReady) fail('no Apps2Samsung certs were handed over');

    // 1. GET /tvapps lists all packages with removable flags.
    call('GET', '/tvapps', null, function (e, code, j) {
        if (e || code !== 200 || !j || !j.ok || j.apps.length !== 4) fail('GET /tvapps: ' + JSON.stringify(j));
        var yt = j.apps.filter(function (a) { return a.id === '9Ur5IzDKqV.TizenYouTube'; })[0];
        var aq = j.apps.filter(function (a) { return a.id === 'I2UuTnjfeL.AquaPlay'; })[0];
        if (!yt || yt.removable !== false) fail('YouTube must be removable: false: ' + JSON.stringify(yt));
        if (!aq || aq.removable !== true || aq.pkgid !== 'I2UuTnjfeL') fail('AquaPlay must be removable: true with pkgid: ' + JSON.stringify(aq));

        // 1b. Older tv-authd without "all" falls back cleanly.
        rejectAllFlag = true;
        tvauthd.list(true, function (err, fallbackApps) {
            rejectAllFlag = false;
            if (err || !fallbackApps || fallbackApps.length !== 2) fail('fallback list without all: ' + (err ? err.message : JSON.stringify(fallbackApps)));
            testInstalls();
        }, sock);
    });
}

function testInstalls() {
    // 2. Install .wgt and .tpk with NO certs handed over.
    uploadAndInstall('Probe.wgt', wgt, {}, function (j) {
        if (!j.ok || j.result.via !== 'tv-authd' || !j.result.reSigned || j.result.level !== 'partner') fail('wgt install via tv-authd: ' + JSON.stringify(j));
        var last = brokerReqs[brokerReqs.length - 1];
        if (last.method !== 'pkg.install' || last.pkg_type !== 'wgt') fail('expected pkg.install wgt: ' + JSON.stringify(last));

        uploadAndInstall('Probe.tpk', tpk, {}, function (j2) {
            if (!j2.ok || j2.result.via !== 'tv-authd') fail('tpk install via tv-authd: ' + JSON.stringify(j2));
            var last2 = brokerReqs[brokerReqs.length - 1];
            if (last2.method !== 'pkg.install' || last2.pkg_type !== 'tpk') fail('expected pkg.install tpk even when temp file has .wgt suffix: ' + JSON.stringify(last2));

            // 3. author_mismatch_requires_reinstall maps to CERT_MISMATCH.
            nextInstallReply = function (req) {
                return { version: 2, id: req.id, status: 'denied', error: 'author_mismatch_requires_reinstall', detail: 'different author' };
            };
            uploadAndInstall('Probe.wgt', wgt, { installed: true }, function (j3) {
                if (j3.ok || j3.code !== 'CERT_MISMATCH') fail('author mismatch must map to CERT_MISMATCH: ' + JSON.stringify(j3));

                // 4. replace: true sends pkg.uninstall(pkgid) then pkg.install.
                var before = brokerReqs.length;
                uploadAndInstall('Probe.wgt', wgt, { installed: true, replace: true }, function (j4) {
                    if (!j4.ok) fail('replace via tv-authd: ' + JSON.stringify(j4));
                    var seq = brokerReqs.slice(before).map(function (r) { return r.method + ':' + (r.pkgid || r.pkg_type); });
                    if (seq.join(',') !== 'pkg.uninstall:A2SProbe01,pkg.install:wgt') fail('replace must uninstall then install: ' + seq.join(','));

                    // 5. user_denied and too_large map to clear broker error codes.
                    nextInstallReply = function (req) { return { version: 2, id: req.id, status: 'denied', error: 'user_denied' }; };
                    uploadAndInstall('Probe.wgt', wgt, {}, function (j5) {
                        if (j5.ok || j5.code !== 'BROKER_DENIED') fail('user_denied must map to BROKER_DENIED: ' + JSON.stringify(j5));
                        nextInstallReply = function (req) { return { version: 2, id: req.id, status: 'denied', error: 'too_large', detail: 'exceeds 128 MiB' }; };
                        uploadAndInstall('Probe.wgt', wgt, {}, function (j6) {
                            if (j6.ok || j6.code !== 'TOO_LARGE') fail('too_large must map to TOO_LARGE: ' + JSON.stringify(j6));
                            testUninstalls();
                        });
                    });
                });
            });
        });
    });
}

function testUninstalls() {
    // 6. Uninstall by app id sends pkgid to tv-authd.
    call('POST', '/uninstall', JSON.stringify({ token: token(), id: 'I2UuTnjfeL.AquaPlay' }), function (e, code, j) {
        if (e || code !== 200 || !j || !j.ok || !j.result.gone) fail('uninstall AquaPlay: ' + JSON.stringify(j));
        var last = brokerReqs[brokerReqs.length - 1];
        if (last.method !== 'pkg.uninstall' || last.pkgid !== 'I2UuTnjfeL') fail('must pass pkgid, not appId, to tv-authd: ' + JSON.stringify(last));

        // 7. Protected package maps to TV_OWN_APP.
        call('POST', '/uninstall', JSON.stringify({ token: token(), id: '9Ur5IzDKqV.TizenYouTube' }), function (e2, code2, j2) {
            if (e2 || code2 !== 200 || !j2 || j2.ok || j2.code !== 'TV_OWN_APP') fail('protected package must map to TV_OWN_APP: ' + JSON.stringify(j2));

            // 8. TV-Store itself is refused before hitting tv-authd.
            var before = brokerReqs.length;
            call('POST', '/uninstall', JSON.stringify({ token: token(), id: 'A2STVStore.Store' }), function (e3, code3, j3) {
                if (e3 || code3 !== 200 || !j3 || j3.ok || j3.code !== 'SELF') fail('self uninstall must be refused: ' + JSON.stringify(j3));
                if (brokerReqs.length !== before) fail('self uninstall must not touch tv-authd');
                testUi();
            });
        });
    });
}

function testUi() {
    var launched = [];
    var cat = {
        generatedAt: new Date().toISOString(),
        providers: [{
            id: 'tizen-community',
            releases: [{
                tag_name: 'latest',
                assets: [{
                    name: 'PartnerApp.wgt',
                    browser_download_url: 'https://example.com/PartnerApp.wgt',
                    size: 1000,
                    digest: 'sha256:' + new Array(65).join('a'),
                    package_id: 'PartApp001',
                    package_version: '2.0.0',
                    required_version: '3.0'
                }]
            }],
            catalog: {
                apps: [{
                    file: 'PartnerApp.wgt',
                    name: 'PartnerApp',
                    category: 'tools',
                    cert_level: 'partner',
                    description: 'Needs partner'
                }]
            }
        }]
    };
    var p = harness.page({
        catalog: cat,
        installed: { 'org.tvauth.ui': '0.1.0', PartApp001: '1.0.0' },
        storage: { 'a2s.tvstore.settings': { autoUpdateApps: true } },
        answer: function (method, route) {
            if (route === '/ping') return { ok: true, certReady: false, certificates: [], broker: { available: true, kind: 'tv-authd', socket: sock }, browser: { enabled: true }, sourceOf: {}, remembered: {}, userSettings: {} };
        }
    });
    var origLaunch = p.window.tizen.application.launch;
    p.window.tizen.application.launch = function (id, ok, err) { launched.push(id); return origLaunch(id, ok, err); };
    p.settle(function () {
        var html = p.html('page');
        if (html.indexOf('card:tvsuite') < 0 || html.indexOf('TV suite') < 0) fail('Hubs row must show the TV suite card when org.tvauth.ui is installed');
        if (html.indexOf('Waiting to be armed') >= 0) fail('TV-Store must be armed when tv-authd is available');
        // Auto-updates must stay paused while tv-authd is active, and Partner apps must be installable.
        p.tick(function () {
            var app = p.app('c:PartnerApp');
            if (!app.can) fail('Partner app must be installable via tv-authd without Apps2Samsung certs: ' + JSON.stringify(app));
            if (p.installs.length !== 0) fail('unattended autoUpdate must not fire while tv-authd is active');
            p.press('', { 'data-act': 'tvsuite' });
            if (launched.indexOf('org.tvauth.ui') < 0) fail('pressing TV suite card must launch org.tvauth.ui: ' + JSON.stringify(launched));
            stop();
            console.log('PASS');
            console.log('  tv-authd detected on /ping without Apps2Samsung certs');
            console.log('  GET /tvapps uses pkg.list { all: true } with fallback for older daemons');
            console.log('  .wgt and .tpk install via pkg.install, CERT_MISMATCH + replace, broker error mapping');
            console.log('  POST /uninstall maps app id -> pkgid, handles protected packages and refuses self');
            console.log('  UI: armed without certs, Partner apps enabled, TV suite Hub card launches org.tvauth.ui, auto-update paused');
            process.exit(0);
        });
    });
}
