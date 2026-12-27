/* Installing a package onto a USB drive through the TV's own SEAL/WAS daemon on loopback :9013 (#195).
 *
 * Alongside wascmd and sdbd's vd_appinstall, the TV runs a Web Application Service daemon that answers
 * plain GET requests on 127.0.0.1:9013. Its installApp function is the only install path that takes a
 * destination: installPath = a mounted removable drive (for example /opt/media/USBDriveA1) puts the app
 * on the stick instead of the TV's internal storage. appType=0 is a .wgt; packetPath is the file to
 * install, which the daemon reads itself, so it has to sit where the daemon's Smack label can reach it
 * (the service's own private folder is not such a place; /tmp is world readable, so the signed package
 * is copied there first and removed after). The daemon trusts the caller's `id` header to name who is
 * asking; TV-Store borrows com.samsung.tv.store, the same id the TV's own store uses for installApp.
 *
 * EXPERIMENTAL and off by default (#195): it is reached only when the USB switch in Settings is on and
 * the app's page passed an installPath. Whether a retail set honours the borrowed id, and whether it
 * installs to the given path and launches from there, is what the first testers find out.
 *
 * What the daemon answers is not documented, so its words alone do not decide: interpret() reads the
 * answers that are known (a refusal, an outright success) and calls the rest 'unknown'. An unknown
 * answer is checked against the daemon's own app list: an app that was not there before and shows up
 * within CONFIRM_MS is installed; one that never shows up is not, and the install path in index.js then
 * falls back to the TV's own storage. ES5, for the TV's Node 4.4.3.
 */
'use strict';
var http = require('http');
var fs = require('fs');
var path = require('path');

var HOST = process.env.A2S_WAS9013_HOST || '127.0.0.1';
var PORT = parseInt(process.env.A2S_WAS9013_PORT || '9013', 10);
var CALLER = process.env.A2S_WAS9013_CALLER || 'com.samsung.tv.store';
var TMP_DIR = process.env.A2S_WAS9013_TMP || '/tmp';
var TIMEOUT_MS = 5 * 60 * 1000;
var MAX_BODY = 256 * 1024;
// How long an answer nobody can read is given to show up in the app list, and how often that is asked.
var CONFIRM_MS = parseInt(process.env.A2S_WAS9013_CONFIRM_MS || '90000', 10);
var CONFIRM_EVERY_MS = parseInt(process.env.A2S_WAS9013_CONFIRM_EVERY_MS || '3000', 10);

// A GET to the daemon with the caller id header. cb(err, { status, body }).
function call(query, callerId, timeoutMs, cb) {
    var done = false;
    function finish(err, res) { if (done) return; done = true; cb(err, res); }
    var req;
    try {
        req = http.request({ host: HOST, port: PORT, path: query, method: 'GET', headers: { id: callerId || CALLER } }, function (res) {
            var body = '';
            res.on('data', function (d) { body += d.toString(); if (body.length > MAX_BODY) { try { res.destroy(); } catch (e) {} } });
            res.on('end', function () { finish(null, { status: res.statusCode, body: body }); });
            // A reply cut off at MAX_BODY ends with close, not end.
            res.on('close', function () { finish(null, { status: res.statusCode, body: body }); });
            res.on('error', function (e) { finish(e); });
        });
    } catch (ex) { return finish(ex); }
    req.on('error', function (e) { finish(e); });
    req.setTimeout(timeoutMs || TIMEOUT_MS, function () {
        var t = new Error('the TV\'s 9013 installer did not answer in ' + Math.round((timeoutMs || TIMEOUT_MS) / 1000) + ' s');
        t.code = 'TIMEOUT';
        try { req.abort(); } catch (e) {}
        finish(t);
    });
    req.end();
}

function query(params) {
    var out = [];
    for (var k in params) if (params.hasOwnProperty(k) && params[k] !== undefined && params[k] !== null) out.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k])));
    return '/?' + out.join('&');
}

// Copy the signed package to a path the daemon can read. cb(err, tmpPath).
function stage(outFile, cb) {
    var dest = path.join(TMP_DIR, 'a2s-' + Date.now() + '-' + path.basename(String(outFile)).replace(/[^A-Za-z0-9._-]/g, '_'));
    var rd = fs.createReadStream(outFile), wr = fs.createWriteStream(dest), done = false;
    function fail(e) { if (done) return; done = true; try { rd.destroy(); } catch (x) {} try { wr.destroy(); } catch (x) {} cb(e); }
    rd.on('error', fail);
    wr.on('error', fail);
    wr.on('finish', function () { if (done) return; done = true; cb(null, dest); });
    rd.pipe(wr);
}

// Whether the daemon's app list names appId. cb({ known, has }): known is false when the list could
// not be read (an error, a bad status, an empty answer), and then has says nothing.
function listed(appId, cb) {
    getAppList(function (err, status, body) {
        var t = String(body || '');
        if (err || status !== 200 || !t.replace(/\s+/g, '')) return cb({ known: false, has: false });
        cb({ known: true, has: t.indexOf(String(appId)) >= 0 });
    });
}

// Install appId's package (the file at outFile) onto installPath, a USB mount.
// cb(err, verdict, body, confirmed): verdict 'ok', 'refused' or 'unusable'; confirmed is true when the
// daemon said so outright or the app list showed the app arrive, false when 'ok' rests on an answer
// that could not be checked (the app was there already, or the list cannot be read).
function installApp(appId, outFile, installPath, cb) {
    listed(appId, function (before) {
        stage(outFile, function (err, pkt) {
            if (err) return cb(err);
            function clean() { try { fs.unlinkSync(pkt); } catch (e) {} }
            var q = query({ module: 'Was', func: 'installApp', appId: appId, appType: 0, packetPath: pkt, installPath: installPath });
            call(q, CALLER, TIMEOUT_MS, function (err, res) {
                if (err) { clean(); return cb(err); }
                var verdict = interpret(res.status, res.body);
                if (verdict !== 'unknown') { clean(); return cb(null, verdict, res.body, verdict === 'ok'); }
                // An answer nobody can read yet. Nothing to hold it against: take the daemon at its word.
                // The copy stays a while: a daemon that answers first and installs after still needs it.
                if (!before.known || before.has) {
                    var later = setTimeout(clean, CONFIRM_MS);
                    if (later && later.unref) later.unref();
                    return cb(null, 'ok', res.body, false);
                }
                var until = Date.now() + CONFIRM_MS;
                (function look() {
                    listed(appId, function (now) {
                        if (now.known && now.has) { clean(); return cb(null, 'ok', res.body, true); }
                        if (Date.now() >= until) { clean(); return cb(null, 'unusable', res.body, false); }
                        setTimeout(look, CONFIRM_EVERY_MS);
                    });
                })();
            });
        });
    });
}

// The installed apps the daemon reports: for the check in Settings and to see an install arrive.
function getAppList(cb) {
    call(query({ module: 'Was', func: 'getAppList', feature: 65535, premium: 1, type: 65535, viewmode: 1, index: 0, count: 200 }), 'rcr-device', 30 * 1000, function (err, res) {
        if (err) return cb(err);
        cb(null, res.status, res.body);
    });
}

// What the daemon said. 'refused': it answered and turned the package down (wascmd's "install
// failed[...]", or an error code other than 0). 'ok': it said outright that it installed. 'unusable':
// no useful answer (a bad status, an empty body). 'unknown': anything else, which installApp checks
// against the app list. The first testers' logs will sharpen this.
function interpret(status, body) {
    var t = String(body || '');
    if (/(?:install|download) failed\[/i.test(t)) return 'refused';
    var code = /"?error_?code"?\s*[:=]\s*"?(-?\d+)/i.exec(t);
    if (code && parseInt(code[1], 10) !== 0) return 'refused';
    if (status && status >= 400) return 'unusable';
    if (!t.replace(/\s+/g, '')) return 'unusable';
    if (/install completed|appInstall return\s*:\s*\[0\]/i.test(t)) return 'ok';
    return 'unknown';
}

module.exports = { installApp: installApp, getAppList: getAppList, listed: listed, interpret: interpret, host: HOST, port: PORT, caller: CALLER };
