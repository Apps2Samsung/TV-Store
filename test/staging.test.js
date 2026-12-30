/* The staging folder (Apps2Samsung#195, a tester's full TV): a package is pushed there for the TV's
 * installer to read. Against the real service and a fake sdbd whose staging folder is a temp dir:
 *   - a push that fails halfway ("No space left on device") leaves no partial file behind;
 *   - packages left there by earlier installs are removed before the next install and by the USB
 *     check, and the log says how much that was;
 *   - a package that is still fresh is left alone: a phone or PC may be pushing it right now;
 *   - the storage the screen read from the TV goes in the log, with the install and with the check. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), cp = require('child_process');
var zip = require('../tizen-app/service/zip.js');
var Buf = require('../tizen-app/service/compat.js');
var fake = require('./fake-sdbd.js');

var SDB = 26187, F = path.join(__dirname, 'fixtures');
function pem(f) { return fs.readFileSync(path.join(F, f), 'utf8'); }
var PC = { name: 'PC - Public', authorKeyPem: pem('author.key'), authorCertPem: pem('author.crt'), distributorKeyPem: pem('distributor.key'), distributorCertPem: pem('distributor.crt') };
var dir = path.join(os.tmpdir(), 'a2s-staging-' + process.pid + '-' + Date.now()); fs.mkdirSync(dir);
var STAGING = path.join(dir, 'staging'); fs.mkdirSync(STAGING);
var wgt = zip.write([{ name: 'index.html', data: Buf.from('<html></html>') },
    { name: 'config.xml', data: Buf.from('<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" version="1.0.0"><name>Probe</name><tizen:application id="A2SProbe01.Probe" package="A2SProbe01" required_version="3.0"/></widget>') }]);
var OK = 'install A2SProbe01.Probe package_path /x was_install_app return WAS_TRUE installing[100] app_id[A2SProbe01.Probe] install completed\n';
var child = null, err = '', handle = null, failPush = false, shells = [];
var WD = setTimeout(function () { fail('watchdog (40 s)' + (err ? '\n' + err : '')); }, 40000);
function stop() { clearTimeout(WD); if (child) child.kill(); if (handle) try { handle.server.close(); } catch (e) {} }
function fail(m) { stop(); console.error('FAIL: ' + m); process.exit(1); }
function call(method, p, data, cb) {
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, headers: data ? { 'Content-Length': data.length, 'Content-Type': typeof data === 'string' ? 'application/json' : 'application/octet-stream' } : {} }, function (res) {
        var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j, b); });
    });
    req.on('error', function (e) { cb(e); });
    if (data) req.write(data);
    req.end();
}
function token() { return fs.readFileSync(path.join(dir, '.a2s-upload-token'), 'utf8').trim(); }
function installUpload(extra, cb) {
    call('PUT', '/upload?name=Probe.wgt', wgt, function (e, code, j) {
        if (e || code !== 200 || !j || !j.ok) fail('upload: ' + code + ' ' + JSON.stringify(j));
        var body = { upload: j.upload.id, token: token(), installed: false };
        Object.keys(extra || {}).forEach(function (k) { body[k] = extra[k]; });
        call('POST', '/install', JSON.stringify(body), function (e, code, j) {
            if (e || code !== 200 || !j) fail('install call: ' + code + ' ' + JSON.stringify(j));
            cb(j);
        });
    });
}
function logs(cb) { call('GET', '/logs', null, function (e, code, j) { cb((j && j.logs || []).join('\n')); }); }
function staged() { return fs.readdirSync(STAGING).sort(); }
function old(name, bytes) { var f = path.join(STAGING, name); fs.writeFileSync(f, Buf.alloc(bytes)); var t = Date.now() / 1000 - 3600; fs.utimesSync(f, t, t); }
var STORAGE = [{ type: 'INTERNAL', capacity: 4294967296, available: 3145728 }, { type: 'USB_HOST', capacity: 32212254720, available: 21474836480 }, { type: 'MMC', capacity: null, available: null }];

fake.start(SDB, {
    shell: function (cmd) { shells.push(cmd); return cmd.indexOf('vd_appinstall') >= 0 ? OK : 'ok\n'; },
    pushFail: function () { return failPush; }
}, function (h) {
    handle = h;
    child = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], { env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH, A2S_SDB_PORT: String(SDB), A2S_STAGING: STAGING }, stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', function (d) { err += d; });
    var tries = 0;
    (function waitUp() {
        call('GET', '/ping', null, function (e, code) {
            if (e || code !== 200) { if (++tries > 100 || child.exitCode !== null) fail('the service never answered /ping' + (err ? '\n' + err : '')); return setTimeout(waitUp, 100); }
            call('POST', '/cert', JSON.stringify({ certificates: [PC] }), function (e, code, j) {
                if (e || code !== 200 || !j.ok) fail('hand-over: ' + code + ' ' + JSON.stringify(j));
                step1();
            });
        });
    })();
});

// 1. The TV's storage runs out during the push: nothing of it stays behind.
function step1() {
    failPush = true;
    installUpload({ storage: STORAGE }, function (j) {
        failPush = false;
        if (j.ok) fail('a push the TV cut short is not an install: ' + JSON.stringify(j));
        if (staged().length) fail('the partial file must not stay in the staging folder: ' + staged().join(', '));
        if (shells.some(function (c) { return c.indexOf('vd_appinstall') >= 0; })) fail('nothing is installed from a push that failed');
        logs(function (text) {
            if (!/the push failed \(.*No space left on device.*\), so the part that was written \([0-9.]+ MB\) is removed from the staging folder/.test(text)) fail('the log says the part was removed:\n' + text);
            if (text.indexOf('install: the TV says about its storage: INTERNAL 3 MB free of 4096 MB; USB_HOST 20480 MB free of 30720 MB; MMC free space unknown; the package is') < 0) fail('the log says what the TV told about its storage:\n' + text);
            step2();
        });
    });
}
// 2. Leftovers of earlier installs go before the next one; a fresh file and another kind of file stay.
function step2() {
    old('Old-One.tpk', 3 * 1048576); old('Old-Two.wgt', 1048576); old('notes.txt', 10);
    fs.writeFileSync(path.join(STAGING, 'Being-Pushed.wgt'), Buf.alloc(2048));
    installUpload({}, function (j) {
        if (!j.ok) fail('the install after it goes through: ' + JSON.stringify(j));
        var left = staged();
        if (left.indexOf('Old-One.tpk') >= 0 || left.indexOf('Old-Two.wgt') >= 0) fail('the old packages should be gone: ' + left.join(', '));
        if (left.indexOf('Being-Pushed.wgt') < 0 || left.indexOf('notes.txt') < 0) fail('a fresh package and a file that is no package stay: ' + left.join(', '));
        logs(function (text) {
            if (text.indexOf('the staging folder held 2 package(s) left from earlier installs; removed 2 (4 MB)') < 0) fail('the log says what was cleared:\n' + text);
            step3();
        });
    });
}
// 3. The USB check clears them too, and says so either way, with the TV's storage.
function step3() {
    old('Old-Three.tpk', 2 * 1048576);
    call('POST', '/usb/probe', JSON.stringify({ storage: STORAGE }), function (e, code, j) {
        if (e || code !== 200) fail('/usb/probe: ' + code);
        if (staged().indexOf('Old-Three.tpk') >= 0) fail('the check clears the staging folder: ' + staged().join(', '));
        call('POST', '/usb/probe', '{}', function () {
            logs(function (text) {
                if (text.indexOf('removed 1 (2 MB)') < 0) fail('the check says what it cleared:\n' + text);
                if (text.indexOf('usb: check, the staging folder holds no package left from an earlier install') < 0) fail('the check says when there is nothing:\n' + text);
                if (text.indexOf('usb: check, the TV says about its storage: INTERNAL 3 MB free of 4096 MB') < 0) fail('the check logs the storage:\n' + text);
                if (text.indexOf('usb: check, the TV says about its storage: nothing, the screen could not read it') < 0) fail('the check says when the screen gave nothing:\n' + text);
                stop();
                console.log('PASS: a push the TV cut short leaves nothing in the staging folder; packages left by earlier installs are cleared before an install and by the USB check, a fresh one stays; the TV\'s storage is in the log');
                process.exit(0);
            });
        });
    });
}
