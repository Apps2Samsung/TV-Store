/* A drive install the TV has not finished when the wait is over (was9013.installing, and the longer
 * wait in installApp), against a fake daemon. A tester's 2018 set took 7 minutes over a 1.5 MB app
 * that TV-Store had called failed after 102 s: the TV's installer runs one app at a time, and it was
 * not done. The daemon's getInstallingApps says what it is working on, so:
 *  - while it names an app, the wait goes on, and the app arriving then is an install;
 *  - when it names none, or cannot be asked, or answers something else, the wait ends as it did;
 *  - an installer that never finishes is given up on after the longest wait.
 * Nothing here touches a real TV. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http');

var srv;
function fail(m) { try { srv.close(); } catch (e) {} console.error('FAIL: ' + m); process.exit(1); }

var TMP = path.join(os.tmpdir(), 'a2s-busy-' + process.pid + '-' + Date.now());
fs.mkdirSync(TMP);
var PORT = 29023;
// apps: the daemon's app list. busy: what getInstallingApps answers, a function of how often it was
// asked ({ status, body }). arriveAt: the app joins the list at this time (0: never).
var apps = [], busy = function () { return { status: 200, body: '{ "id" : null, "req" : "getInstallingApps", "rsp" : 0 }' }; }, arriveAt = 0, asked = 0, seen = [];
function naming(ids) { return { status: 200, body: JSON.stringify({ id: null, req: 'getInstallingApps', rsp: ids.map(function (i) { return { app_id: i, app_title: i, is_premium_game: 0 }; }) }) }; }
srv = http.createServer(function (req, res) {
    var q = require('url').parse(req.url, true).query;
    seen.push({ func: q.func, id: req.headers.id });
    if (q.func === 'getAppList') {
        var list = apps.slice();
        if (arriveAt && Date.now() >= arriveAt) list.push('late.App');
        return res.end(JSON.stringify({ rsp: { applist: list.map(function (a) { return { app_id: a }; }) } }));
    }
    if (q.func === 'getInstallingApps') { var b = busy(++asked); res.statusCode = b.status; return res.end(b.body); }
    res.end('{ "id" : null, "req" : "installApp", "rsp" : 0 }');
});

process.env.A2S_WAS9013_PORT = String(PORT);
process.env.A2S_WAS9013_TMP = TMP;
process.env.A2S_WAS9013_CONFIRM_MS = '300';
process.env.A2S_WAS9013_CONFIRM_EVERY_MS = '40';
process.env.A2S_WAS9013_BUSY_STEP_MS = '250';
process.env.A2S_WAS9013_BUSY_MAX_MS = '1500';
var was = require('../tizen-app/service/was9013.js');

var drive = path.join(TMP, 'USBDriveA1');
fs.mkdirSync(drive);
var pkg = path.join(drive, 'job.signed.wgt');
fs.writeFileSync(pkg, 'SIGNED');

// One install of late.App from the drive. then(err, verdict, confirmed, took, waits, lines).
function install(then) {
    var waits = [], lines = [], t0 = Date.now();
    asked = 0; seen = [];
    was.installApp('late.App', pkg, drive, function (err, verdict, body, confirmed) { then(err, verdict, confirmed, Date.now() - t0, waits, lines); },
        { driveOnly: true, log: function (m) { lines.push(m); }, onWait: function (ms, plan, ids) { waits.push({ ms: ms, ids: ids || null }); } });
}

srv.listen(PORT, '127.0.0.1', function () {
    // 1. installing(): a list, none, an error code, no answer, words nobody knows.
    busy = function () { return naming(['3201606009684', 'late.App']); };
    was.installing(function (a) {
        if (!a.known || a.ids.join(',') !== '3201606009684,late.App') fail('a list of two: ' + JSON.stringify(a));
        if (seen[seen.length - 1].id !== 'com.samsung.tv.store') fail('the caller id of getInstallingApps: ' + seen[seen.length - 1].id);
        busy = function () { return { status: 200, body: '{ "id" : null, "req" : "getInstallingApps", "rsp" : 0 }' }; };
        was.installing(function (b) {
            if (!b.known || b.ids.length) fail('rsp 0 is an installer with nothing to do: ' + JSON.stringify(b));
            busy = function () { return { status: 200, body: '{ "id" : null, "req" : "getInstallingApps", "rsp" : -1 }' }; };
            was.installing(function (c) {
                if (c.known) fail('an error code is not an answer to go by: ' + JSON.stringify(c));
                busy = function () { return { status: 500, body: '' }; };
                was.installing(function (d) {
                    if (d.known) fail('a bad status is not an answer to go by');
                    busy = function () { return { status: 200, body: 'install completed' }; };
                    was.installing(function (e) {
                        if (e.known) fail('words that are not the list are not gone by');
                        busy = function () { return { status: 200, body: '{ "rsp" : [ { "app_title" : "no id" } ] }' }; };
                        was.installing(function (f) {
                            if (f.known) fail('a list that names no app id is not gone by: ' + JSON.stringify(f));
                            busy = function () { return { status: 200, body: '{ "rsp" : "0" }' }; };
                            was.installing(function (g) {
                                if (g.known) fail('a string is not the number 0: ' + JSON.stringify(g));
                                waitCases();
                            });
                        });
                    });
                });
            });
        });
    });
});

function waitCases() {
    // 2. The installer is still at work when the wait ends, and the app arrives after it: installed.
    apps = ['other.App']; arriveAt = Date.now() + 700;
    busy = function () { return naming(['late.App']); };
    install(function (err, verdict, confirmed, took, waits, lines) {
        if (err || verdict !== 'ok' || confirmed !== true) fail('busy, then arrives: ' + (err ? err.message : verdict + ' ' + confirmed));
        if (took < 600) fail('it cannot have arrived before 700 ms: ' + took);
        if (waits.length < 2 || waits[0].ids !== null || waits[0].ms !== 300) fail('the first wait is the plain one: ' + JSON.stringify(waits));
        if (!waits[1].ids || waits[1].ids.join(',') !== 'late.App' || waits[1].ms > 250) fail('the longer wait names what the installer is at, a step at a time: ' + JSON.stringify(waits));
        if (lines.join('\n').indexOf('as the wait starts the TV\'s installer is working on: late.App') < 0) fail('the log says what the installer named at the start: ' + lines.join(' | '));

        // 3. The installer names nothing: the wait ends when it did before.
        arriveAt = 0;
        busy = function () { return { status: 200, body: '{ "rsp" : 0 }' }; };
        install(function (err, verdict, confirmed, took, waits, lines) {
            if (err || verdict !== 'unusable' || confirmed !== false) fail('idle installer, never arrives: ' + (err ? err.message : verdict + ' ' + confirmed));
            if (took > 1200) fail('an idle installer must not make the wait longer: ' + took + ' ms');
            if (waits.length !== 1) fail('no longer wait for an idle installer: ' + JSON.stringify(waits));
            if (lines.join('\n').indexOf('names no app it is working on') < 0) fail('the log says the installer named nothing: ' + lines.join(' | '));

            // 4. The installer cannot be asked: as before too.
            busy = function () { return { status: 500, body: '' }; };
            install(function (err, verdict, confirmed, took, waits, lines) {
                if (err || verdict !== 'unusable') fail('installer that does not answer: ' + (err ? err.message : verdict));
                if (waits.length !== 1 || took > 1200) fail('no longer wait when the installer cannot be asked: ' + JSON.stringify(waits) + ' ' + took);
                if (lines.join('\n').indexOf('does not say what it is working on') < 0) fail('the log says the installer could not be asked: ' + lines.join(' | '));

                // 5. Busy with another app of the TV's own: this install waits behind it.
                arriveAt = Date.now() + 650;
                busy = function (n) { return n < 3 ? naming(['3201606009684']) : naming(['late.App']); };
                install(function (err, verdict, confirmed) {
                    if (err || verdict !== 'ok' || confirmed !== true) fail('waits behind the TV\'s own install: ' + (err ? err.message : verdict + ' ' + confirmed));

                    // 6. An installer that never finishes: given up on after the longest wait.
                    arriveAt = 0;
                    busy = function () { return naming(['late.App']); };
                    install(function (err, verdict, confirmed, took, waits) {
                        if (err || verdict !== 'unusable' || confirmed !== false) fail('busy for ever: ' + (err ? err.message : verdict + ' ' + confirmed));
                        if (took < 1400 || took > 4000) fail('the longest wait is 1500 ms here: ' + took);
                        if (waits.length < 3) fail('several longer waits before giving up: ' + JSON.stringify(waits));

                        // 7. Busy, and the installer finishes without the app: the wait ends with it.
                        busy = function (n) { return n < 3 ? naming(['late.App']) : { status: 200, body: '{ "rsp" : 0 }' }; };
                        install(function (err, verdict, confirmed, took) {
                            if (err || verdict !== 'unusable') fail('busy, then done without the app: ' + (err ? err.message : verdict));
                            if (took > 1400) fail('the wait should end when the installer is done, before the longest wait: ' + took);
                            srv.close();
                            console.log('PASS: the installer\'s own list of what it is working on makes the wait longer, never shorter, and not for ever');
                        });
                    });
                });
            });
        });
    });
}
