/* Uninstall of an app the TV's own list leaves out, through the real service: a fake sdbd answers the
 * TV's commands, and a stand-in for the TV's package manager (tizen.application, loaded before the
 * service) says what is installed. The app service answers 132 (it has no record of the app), so:
 *  - the package manager is asked itself (0 appuninstall) by the package id it gives, here the whole
 *    app id, and never by the ten characters read off the app id;
 *  - when that leaves the app, sdbd's app command service is asked (appcmd:uninstall);
 *  - when both leave it, the refusal carries the answers;
 *  - an app the TV keeps (131) reaches neither.
 * Nothing here touches a real TV. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), cp = require('child_process');
var fake = require('./fake-sdbd.js');

function fail(m) { stop(); console.error('FAIL: ' + m); process.exit(1); }
var SDB = 26199;
var dir = path.join(os.tmpdir(), 'a2s-unlisted-' + process.pid + '-' + Date.now()); fs.mkdirSync(dir);
var PM = path.join(dir, 'pm.json');
// The package manager's apps: app id -> package id. Written by the test, read by the stand-in.
var pm = {};
function save() { fs.writeFileSync(PM, JSON.stringify(pm)); }
var PRELOAD = path.join(dir, 'tizen-standin.js');
fs.writeFileSync(PRELOAD, [
    'var fs = require("fs");',
    'function apps() { try { return JSON.parse(fs.readFileSync(' + JSON.stringify(PM) + ', "utf8")); } catch (e) { return {}; } }',
    'global.tizen = { application: {',
    '    getAppInfo: function (id) { var a = apps(); if (!a.hasOwnProperty(id)) { var e = new Error("no such app"); e.name = "NotFoundError"; throw e; } return { id: id, packageId: a[id], iconPath: "" }; },',
    '    getAppSharedURI: function (id) { var a = apps(); if (!a.hasOwnProperty(id)) { var e = new Error("no such app"); e.name = "NotFoundError"; throw e; } return "file:///opt/usr/apps/" + a[id] + "/shared/"; }',
    '} };'
].join('\n'));

var shells = [], appcmds = [];
// What the TV does with each way, set per case.
var verbRemoves = false, appcmdRemoves = false, serviceCode = '132';
function dropPackage(pkg) { Object.keys(pm).forEach(function (id) { if (pm[id] === pkg) delete pm[id]; }); save(); }
var child = null, err = '', handle = null;
var WD = setTimeout(function () { fail('watchdog (60 s)' + (err ? '\n' + err : '')); }, 60000);
function stop() { clearTimeout(WD); if (child) child.kill(); if (handle) try { handle.server.close(); } catch (e) {} }

fake.start(SDB, {
    shell: function (cmd) {
        shells.push(cmd);
        if (cmd === '0 vd_applist') return 'get app list...\napps count: 0\nspend time for wascmd is [82]ms\n';
        var m = /^0 vd_appuninstall (\S+)$/.exec(cmd);
        if (m) return 'uninstall ' + m[1] + ' app_id[' + m[1] + '] uninstall start app_id[' + m[1] + '] uninstall failed[' + serviceCode + '] spend time for wascmd is [26]ms cmd_ret:0\n';
        m = /^0 appuninstall (\S+)$/.exec(cmd);
        if (m) { if (verbRemoves) { dropPackage(m[1]); return 'key[end] val[ok]\n'; } return 'closed\n'; }
        return 'ok\n';
    },
    appcmd: function (cmd) {
        appcmds.push(cmd);
        var m = /^uninstall:(\S+)$/.exec(cmd);
        if (m && appcmdRemoves) { dropPackage(m[1]); return '\nappcmd_exitcode:0\n'; }
        return '\nappcmd_exitcode:1\n';
    }
}, function (h) {
    handle = h;
    save();
    child = cp.spawn(process.execPath, ['-r', PRELOAD, path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], { env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH, A2S_SDB_PORT: String(SDB), A2S_PACKAGE_ID: 'A2STVStore' }, stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', function (d) { err += d; });
    var tries = 0;
    (function waitUp() {
        call('GET', '/ping', null, function (e, code) {
            if (e || code !== 200) { if (++tries > 100 || child.exitCode !== null) fail('the service never answered /ping' + (err ? '\n' + err : '')); return setTimeout(waitUp, 100); }
            run();
        });
    })();
});

function call(method, p, obj, cb) {
    var data = obj ? JSON.stringify(obj) : null;
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, headers: data ? { 'Content-Length': Buffer.byteLength(data), 'Content-Type': 'application/json' } : {} }, function (res) {
        var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j, b); });
    });
    req.on('error', function (e) { cb(e); });
    if (data) req.write(data);
    req.end();
}
function token() { return fs.readFileSync(path.join(dir, '.a2s-upload-token'), 'utf8').trim(); }
function remove(id, cb) { shells = []; appcmds = []; call('POST', '/uninstall', { token: token(), id: id }, function (e, code, j, raw) { if (e || !j) fail('POST /uninstall ' + id + ': ' + (e ? e.message : code + ' ' + raw)); cb(j, code); }); }
function sent(what) { return shells.filter(function (c) { return c.indexOf(what) === 0; }); }

function run() {
    // 1. The package manager removes it when asked itself, by its real package id.
    pm = { 'NuvioTV002.Nuvio': 'NuvioTV002.Nuvio' }; save();
    verbRemoves = true; appcmdRemoves = false; serviceCode = '132';
    remove('NuvioTV002.Nuvio', function (j) {
        if (!j.ok || !j.result || j.result.gone !== true || j.result.unlisted !== true) fail('removed through the package manager: ' + JSON.stringify(j));
        if (JSON.stringify(sent('0 appuninstall')) !== JSON.stringify(['0 appuninstall NuvioTV002.Nuvio'])) fail('asked by the real package id alone: ' + JSON.stringify(shells));
        if (!sent('0 vd_appuninstall').length) fail('the app service is asked first: ' + JSON.stringify(shells));
        if (shells.indexOf('0 vd_appuninstall NuvioTV002.Nuvio') > shells.indexOf('0 appuninstall NuvioTV002.Nuvio')) fail('the order: ' + JSON.stringify(shells));
        if (appcmds.length) fail('the second way is not needed: ' + JSON.stringify(appcmds));

        // 2. The verb leaves it (a set without it): sdbd's app command service removes it.
        pm = { 'BtrOrigin1.StremioOrigin': 'BtrOrigin1' }; save();
        verbRemoves = false; appcmdRemoves = true;
        remove('BtrOrigin1.StremioOrigin', function (j) {
            if (!j.ok || !j.result || j.result.gone !== true) fail('removed through appcmd: ' + JSON.stringify(j));
            if (JSON.stringify(sent('0 appuninstall')) !== JSON.stringify(['0 appuninstall BtrOrigin1'])) fail('the verb first: ' + JSON.stringify(shells));
            if (JSON.stringify(appcmds) !== JSON.stringify(['uninstall:BtrOrigin1'])) fail('then appcmd, by package id: ' + JSON.stringify(appcmds));

            // 3. Both leave it: a refusal with the answers, and the app is still there.
            pm = { 'KeptPkg001.App': 'KeptPkg001' }; save();
            verbRemoves = false; appcmdRemoves = false;
            remove('KeptPkg001.App', function (j) {
                if (j.ok || j.code !== 'UNINSTALL_FAILED') fail('kept by every way: ' + JSON.stringify(j));
                var msg = String(j.error || j.message || JSON.stringify(j));
                if (msg.indexOf('132') < 0) fail('the app service\'s answer is in the message: ' + msg);
                if (msg.indexOf('package manager itself was asked too') < 0) fail('the message says the package manager was asked: ' + msg);
                if (appcmds.length !== 1 || sent('0 appuninstall').length !== 1) fail('each way once: ' + JSON.stringify(shells) + ' ' + JSON.stringify(appcmds));
                if (/[\u2013\u2014]/.test(msg)) fail('no dashes in a message');

                // 4. The TV keeps the app (131): the package manager is not asked behind its back.
                serviceCode = '131'; verbRemoves = true; appcmdRemoves = true;
                remove('KeptPkg001.App', function (j) {
                    if (j.ok) fail('131 is a refusal: ' + JSON.stringify(j));
                    if (sent('0 appuninstall').length || appcmds.length) fail('131 reaches neither way: ' + JSON.stringify(shells) + ' ' + JSON.stringify(appcmds));
                    if (!pm['KeptPkg001.App']) fail('the app must still be there');

                    // 5. TV-Store's own package is never sent to the package manager.
                    serviceCode = '132';
                    pm = { 'A2STVStore.Store': 'A2STVStore' }; save();
                    remove('A2STVStore.Store', function (j) {
                        if (j.ok) fail('TV-Store does not remove itself: ' + JSON.stringify(j));
                        if (shells.filter(function (c) { return c.indexOf('uninstall') >= 0; }).length || appcmds.length) fail('nothing is sent for TV-Store itself: ' + JSON.stringify(shells));
                        stop();
                        console.log('PASS: an app without a record goes to the package manager by its real package id, then to appcmd, and 131 and TV-Store itself reach neither');
                    });
                });
            });
        });
    });
}
