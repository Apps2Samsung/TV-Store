/* Installing a package onto a USB drive through the TV's own SEAL/WAS daemon on loopback :9013 (#195).
 *
 * Alongside wascmd and sdbd's vd_appinstall, the TV runs a Web Application Service daemon that answers
 * plain GET requests on 127.0.0.1:9013. Its installApp function is the only install path that takes a
 * destination: installPath = a mounted removable drive (for example /opt/media/USBDriveA1) puts the app
 * on the stick instead of the TV's internal storage. appType=0 is a package, .wgt or .tpk; packetPath is the file to
 * install, which the daemon reads itself, so it has to sit where the daemon's Smack label can reach it
 * (the service's own private folder is not such a place; /tmp is world readable, so the signed package
 * is copied there first and removed after). The daemon trusts the caller's `id` header to name who is
 * asking; TV-Store borrows com.samsung.tv.store, the same id the TV's own store uses for installApp.
 *
 * A .tpk goes with appType 0 as well: a tester installed one on a drive that way and the app list gave
 * its path on the drive. The values 1 and 4, guessed before that, never took.
 *
 * opts.driveOnly (what the service asks for): the package is read from the drive and never copied to
 * /tmp. A drive is picked because the TV has no room, and /tmp is the TV's memory. The firmware backs
 * this: the app service reads packages off a drive itself (its own USB app install does), and with a
 * drive as the target it keeps its temporary copy on the drive too (<mount>/SmartTV/<id>/temp/ for a
 * .wgt, inside the app's own image for a .tpk).
 *
 * What a TV's firmware says (T-KTSU2UABC, a 2020 set; read, not tried on a TV):
 *  - appType is not the kind of package. It says what appId is: 0 an app id, 1 a run title, which the
 *    app service then looks up on Samsung's server. That is why only 0 ever took.
 *  - installPath has to lie on a USB mount the TV knows; the app service cuts it back to the mount and
 *    installs under <mount>/SmartTV/<the TV's id>/. A folder it does not accept is code 112.
 *  - The package file has to be readable by the app service (code 16 when it is not), and there has to
 *    be room: twice the file for a .wgt, the file plus its unpacked size for a .tpk (code 116).
 *  - An app on a drive is marked as such. At every start the app service marks all of them unavailable
 *    and brings each back once the drive is seen with that folder on it; an unavailable app is in none
 *    of the TV's lists (getAppList and getAppInfoByTizenid both leave it out) while the package manager
 *    still has it. Installing it again is a reinstall for the app service; for a .tpk it removes the
 *    old copy first. So "the package manager has it, the list does not" is what a pulled drive leaves.
 *  - A 2018 set (T-KTM2LAKUC, Tizen 4.0) has the same installApp, the same folder rule
 *    (<mount>/SmartTV/<id>/) and the same hiding of drive apps, and its .wgt installer knows drives.
 *    It has no app2usb part and its .tpk installer is the stock one: a .tpk does not go on a drive
 *    there. It also does not copy its log to a drive's Log folder. The service holds a .tpk for a
 *    drive back below Tizen 5.0.
 *  - A 2019 set (T-MSLDEUC, Tizen 5.0) has the app2usb part: its temp dir check compares the package
 *    type with "tpk" and then makes room on the drive, as the 2020 set does.
 *  - Who may call: the library behind this port holds a fixed list of callers it treats as the TV's
 *    own, matched by name against the `id` header. Both ids used here are on it: rcr-device (the app
 *    list) and com.samsung.tv.store (installApp). So the borrowed id is not luck on this firmware.
 *  - The app service never takes an app over from the package manager. An install through it is the
 *    only thing that writes its record, which is the one way an app gets into the TV's list.
 *
 * EXPERIMENTAL and off by default (#195): it is reached only when the USB switch in Settings is on and
 * the app's page passed an installPath. Whether a retail set honours the borrowed id, and whether it
 * installs to the given path and launches from there, is what the first testers find out.
 *
 * What the daemon answers is not documented, so its words alone do not decide: interpret() reads the
 * answers that are known (a refusal, an outright success) and calls the rest 'unknown'. An unknown
 * answer is checked against the daemon's own app list: an app that was not there before and shows up
 * within CONFIRM_MS is installed; one that never shows up is not, unless the TV's installer says it is
 * still at work (installing()), in which case the wait goes on. The install path in index.js then
 * reports the drive install as failed. The app list is the app service's own; the TV's package manager
 * keeps another, and a native app has been seen in that one alone (a 2018 set, three .tpk that open by
 * id while no list of the TV shows them). So where the caller can ask the package manager
 * (opts.platform), an app that was not there before and is there after counts as installed too.
 * ES5, for the TV's Node 4.4.3.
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
// How long the app list still gets once the package manager has the app, before that alone settles it.
var PLATFORM_GRACE_MS = parseInt(process.env.A2S_WAS9013_PLATFORM_GRACE_MS || '20000', 10);
// How long an answer nobody can read is given to show up in the app list, and how often that is asked.
var CONFIRM_MS = parseInt(process.env.A2S_WAS9013_CONFIRM_MS || '90000', 10);
var CONFIRM_EVERY_MS = parseInt(process.env.A2S_WAS9013_CONFIRM_EVERY_MS || '3000', 10);
// When the wait is over and the app is not there, the TV's installer is asked what it is busy with
// (getInstallingApps). While it names anything, the wait goes on in steps of BUSY_STEP_MS, for at
// most BUSY_MAX_MS counted from the first wait's start. The page gives an install 20 minutes in all
// (app.js), and the download and the signing come out of that too, so this stays well under it.
var BUSY_STEP_MS = parseInt(process.env.A2S_WAS9013_BUSY_STEP_MS || '60000', 10);
var BUSY_MAX_MS = parseInt(process.env.A2S_WAS9013_BUSY_MAX_MS || String(12 * 60 * 1000), 10);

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

// What the TV's installer says it is working on right now. cb({ known, ids }): known is false when
// it could not be asked or answered something else than a list or 0, and then ids says nothing.
//
// Read in a 2018 set's firmware (T-KTM2LAKUC, libseal-app-fwk.so, m_GetInstallingApps; the 2019 and
// 2020 images have the same function): no parameters; the answer's rsp is a list of
// { app_id, app_title, is_premium_game } for the installs the app service has queued or running, 0
// when there are none, and the error code when the app service could not be asked. The app service
// installs one app at a time (CAppInstallerMgr keeps a list and starts the next when one ends), so
// an install asked for here waits behind whatever the TV is installing or updating by itself. Not
// seen on a TV yet: whether an install to a drive is in this list for as long as it runs is what the
// first logs show, which is why this only ever makes the wait longer, never shorter.
function installing(cb) {
    call(query({ module: 'Was', func: 'getInstallingApps' }), CALLER, 8000, function (err, res) {
        if (err || !res || res.status !== 200) return cb({ known: false, ids: [] });
        var r;
        try { var j = JSON.parse(String(res.body || '')); r = j ? j.rsp : undefined; } catch (e) { return cb({ known: false, ids: [] }); }
        if (r === 0) return cb({ known: true, ids: [] });
        if (!r || typeof r !== 'object' || typeof r.length !== 'number') return cb({ known: false, ids: [] });
        var ids = [];
        for (var i = 0; i < r.length; i++) if (r[i] && r[i].app_id !== undefined && r[i].app_id !== null && String(r[i].app_id)) ids.push(String(r[i].app_id));
        // A list that names no app is not a list this code can read.
        cb(ids.length ? { known: true, ids: ids } : { known: r.length === 0, ids: [] });
    });
}

// Whether file sits on the drive itself (TV-Store keeps an install's work files there when it can).
function under(file, dir) {
    var f = path.resolve(String(file || '')), d = path.resolve(String(dir || ''));
    return !!dir && f.length > d.length && f.indexOf(d) === 0 && /[\\\/]/.test(f.charAt(d.length));
}

// Install appId's package (the file at outFile) onto installPath, a USB mount.
// cb(err, verdict, body, confirmed, how): verdict 'ok', 'refused' or 'unusable'; confirmed is true when
// the daemon said so outright or the app list showed the app arrive, false when 'ok' rests on an answer
// that could not be checked (the app was there already, or the list cannot be read). how says what
// the answer came from: { appType, direct }.
//
// opts.appTypes: the appType values to try in order, [0] when left out, which is what both a .wgt
// and a .tpk take. More than one value is for trying others; the first one the daemon takes wins.
// A package that already sits on the drive is handed over where it is, with no copy in the TV's /tmp,
// but only when the app list can tell whether it arrived: the daemon may not be able to read the
// drive, and an answer nobody can check would then pass for an install. When the daemon does not take
// it from the drive, the copy in /tmp is tried as before. opts.log gets a line per try that failed.
//
// opts.platform(appId) asks the TV's package manager: { known, has, place }, known false when it
// cannot be asked. An app it did not have before and has after is installed, whatever the app list
// says: the answer is then 'ok', not confirmed, with how.platform true and how.place where it is.
// An app it had before proves nothing either way; how.hadBefore then says so on a try that failed.
function installApp(appId, outFile, installPath, cb, opts) {
    opts = opts || {};
    var types = opts.appTypes && opts.appTypes.length ? opts.appTypes.slice() : [0];
    var say = typeof opts.log === 'function' ? opts.log : function () {};
    // How long the app gets to show up in the TV's list (opts.confirmMs: the caller knows the
    // package's size, and a big one takes the TV minutes). opts.onWait(ms) hears when a wait starts.
    var wait = opts.confirmMs > 0 ? opts.confirmMs : CONFIRM_MS;
    function ask() {
        var none = { known: false, has: false, place: '' };
        if (typeof opts.platform !== 'function') return none;
        try { var p = opts.platform(appId); return p && p.known ? { known: true, has: !!p.has, place: String(p.place || '') } : none; } catch (e) { return none; }
    }
    var had = ask();
    listed(appId, function (before) {
        var checkable = before.known && !before.has;
        var hadBefore = had.known && had.has && checkable;
        if (hadBefore) say('the TV\'s package manager already has ' + appId + (had.place ? ' (' + had.place + ')' : '') + ' though the TV\'s list does not show it; this try cannot be checked against the package manager');
        var plans = [], copy = null, last = { err: null, verdict: 'unusable', body: '' };
        if (opts.driveOnly) {
            // A drive was picked because the TV itself has no room: the package is read where it
            // sits on the drive and nothing is copied to the TV, not to /tmp (its memory) either.
            if (!under(outFile, installPath)) { var off = new Error('the package is not on the USB drive, and nothing is to be put on the TV itself'); off.code = 'NOT_ON_DRIVE'; return cb(off); }
            types.forEach(function (t) { plans.push({ appType: t, direct: true }); });
        } else {
            if (checkable && under(outFile, installPath)) plans.push({ appType: types[0], direct: true });
            types.forEach(function (t) { plans.push({ appType: t, direct: false }); });
        }
        function clean() { if (copy) { try { fs.unlinkSync(copy); } catch (e) {} copy = null; } }
        function packet(plan, then) {
            if (plan.direct) return then(null, outFile);
            if (copy) return then(null, copy);
            stage(outFile, function (err, pkt) { if (!err) copy = pkt; then(err, pkt); });
        }
        function give(err, verdict, body, confirmed, plan) { clean(); cb(err, verdict, body, confirmed, plan); }
        (function attempt(i) {
            var plan = plans[i];
            function next(why) {
                if (i + 1 >= plans.length) { plan.hadBefore = hadBefore; return last.err ? give(last.err) : give(null, last.verdict, last.body, false, plan); }
                var words = String(last.body || '').replace(/\s+/g, ' ').trim().slice(0, 300);
                say('appType ' + plan.appType + (plan.direct ? ', read from the drive' : '') + ' did not take (' + why + (words ? ', the installer said: ' + words : '') + '); trying appType ' + plans[i + 1].appType + (plans[i + 1].direct ? ', read from the drive' : ', from a copy in ' + TMP_DIR));
                attempt(i + 1);
            }
            packet(plan, function (err, pkt) {
                if (err) { last = { err: err, verdict: 'unusable', body: '' }; return next(err.message); }
                var q = query({ module: 'Was', func: 'installApp', appId: appId, appType: plan.appType, packetPath: pkt, installPath: installPath });
                call(q, CALLER, TIMEOUT_MS, function (err, res) {
                    if (err) { last = { err: err, verdict: 'unusable', body: '' }; return next(err.message); }
                    var verdict = interpret(res.status, res.body);
                    last = { err: null, verdict: verdict, body: res.body };
                    if (verdict === 'ok') return give(null, 'ok', res.body, true, plan);
                    // The installer's own refusal: it read the package and said no. Another try changes nothing.
                    if (verdict === 'refused' && /(?:install|download) failed\[/i.test(String(res.body || ''))) return give(null, 'refused', res.body, false, plan);
                    if (verdict !== 'unknown') return next(verdict);
                    // An answer nobody can read yet. Nothing to hold it against: take the daemon at its word.
                    // The copy stays a while: a daemon that answers first and installs after still needs it.
                    if (!checkable) {
                        var kept = copy; copy = null;
                        var later = setTimeout(function () { try { fs.unlinkSync(kept); } catch (e) {} }, wait);
                        if (later && later.unref) later.unref();
                        return cb(null, 'ok', res.body, false, plan);
                    }
                    var until = 0, seenAt = 0, hardUntil = 0;
                    // The wait is over and the app is not there. An installer that is still working
                    // gets more time: a TV that is installing or updating other apps runs this one
                    // after them, and on a tester's 2018 set a 1.5 MB app landed 7 minutes after it
                    // was asked for, 5 of them after it had been called failed here.
                    function overdue(giveUp) {
                        if (Date.now() >= hardUntil) return giveUp();
                        installing(function (busy) {
                            if (!busy.known || !busy.ids.length) return giveUp();
                            var more = Math.min(BUSY_STEP_MS, hardUntil - Date.now());
                            if (more <= 0) return giveUp();
                            until = Date.now() + more;
                            if (typeof opts.onWait === 'function') opts.onWait(more, plan, busy.ids);
                            setTimeout(look, CONFIRM_EVERY_MS);
                        });
                    }
                    function look() {
                        listed(appId, function (now) {
                            if (now.known && now.has) return give(null, 'ok', res.body, true, plan);
                            // The package manager has it now and did not before: it is installed. The
                            // app list gets a little longer to follow, then this settles it.
                            var p = had.known && !had.has ? ask() : null;
                            if (p && p.known && p.has) {
                                if (!seenAt) seenAt = Date.now();
                                if (Date.now() - seenAt >= PLATFORM_GRACE_MS || Date.now() >= until) { plan.platform = true; plan.place = p.place; return give(null, 'ok', res.body, false, plan); }
                            }
                            if (Date.now() >= until) return overdue(function () { last.verdict = 'unusable'; next('the app did not show up in the TV\'s list'); });
                            setTimeout(look, CONFIRM_EVERY_MS);
                        });
                    }
                    // What the installer names at the start goes in the log before the wait's own
                    // line: it is what shows, in a tester's log, whether this list can be gone by.
                    installing(function (first) {
                        say('as the wait starts the TV\'s installer ' + (!first.known ? 'does not say what it is working on' : first.ids.length ? 'is working on: ' + first.ids.slice(0, 6).join(', ') : 'names no app it is working on'));
                        until = Date.now() + wait; hardUntil = Date.now() + Math.max(wait, BUSY_MAX_MS);
                        if (typeof opts.onWait === 'function') opts.onWait(wait, plan);
                        look();
                    });
                });
            });
        })(0);
    });
}

// The appType values the app list holds, as "2 x12, 4 x3": what a report needs to tell which value
// the daemon uses for which kind of app. '' when the list names none.
function appTypes(body) {
    var re = /"app_?type"\s*:\s*"?([A-Za-z0-9_-]+)/gi, m, n = {}, keys = [];
    while ((m = re.exec(String(body || '')))) { if (!n[m[1]]) { n[m[1]] = 0; keys.push(m[1]); } n[m[1]]++; }
    return keys.sort().map(function (k) { return k + ' x' + n[k]; }).join(', ');
}

// The installed apps the daemon reports: for the check in Settings and to see an install arrive.
function getAppList(cb, type, timeoutMs) {
    call(query({ module: 'Was', func: 'getAppList', feature: 65535, premium: 1, type: type === undefined ? 65535 : type, viewmode: 1, index: 0, count: 200 }), 'rcr-device', timeoutMs || 30 * 1000, function (err, res) {
        if (err) return cb(err);
        cb(null, res.status, res.body);
    });
}

// The app ids an app list names, in its order and each once.
function appIds(body) {
    var re = /"app_?id"\s*:\s*"([^"]+)"/gi, m, seen = {}, out = [];
    while ((m = re.exec(String(body || '')))) if (!seen[m[1]]) { seen[m[1]] = true; out.push(m[1]); }
    return out;
}

// Where the daemon says each app is: [{ id, title, path }] from the list's app_id, app_title and
// app_installed_path. The path is the one thing that tells an app on a USB drive from one on the TV's
// own storage. [] when the list cannot be read.
function places(body) {
    var list = null;
    try { var j = JSON.parse(String(body || '')); list = j && j.rsp && j.rsp.applist; } catch (e) {}
    if (!list || typeof list.length !== 'number') return [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var a = list[i] || {};
        if (a.app_id === undefined || a.app_id === null) continue;
        out.push({ id: String(a.app_id), title: String(a.app_title || a.app_runtitle || ''), path: String(a.app_installed_path || '') });
    }
    return out;
}

// The app list asked for one type bit at a time. The list is asked with type=65535, all sixteen bits,
// so the type reads as a mask: which bit brings back which apps says what the daemon calls a web app
// and what a native one, and so which appType a .tpk would take, if any. Only reads, nothing is
// installed. cb(lines): one line per bit, for the log a tester sends.
function sweep(cb) {
    var lines = [], bit = 0;
    (function next() {
        if (bit > 15) return cb(lines);
        var type = 1 << bit; bit++;
        getAppList(function (err, status, body) {
            var ids = appIds(body), t = String(body || '').replace(/\s+/g, ' ').trim();
            lines.push('type ' + type + ': ' + (err ? 'no answer: ' + err.message
                : 'status ' + status + ', ' + t.length + ' characters, ' + ids.length + ' apps' + (ids.length ? ' (' + ids.slice(0, 6).join(', ') + (ids.length > 6 ? ', ...' : '') + ')' : '')
                  + ', app types in it: ' + (appTypes(body) || 'none named') + (ids.length ? '' : ', says: ' + (t.slice(0, 160) || 'nothing'))));
            next();
        }, type, 8000);
    })();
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

// How long an install of size bytes gets to show up in the TV's list: 90 s, plus 6 s for every
// megabyte, at most 10 minutes. A 2018 set took 49 s to sign a 93 MB package and 42 s to download
// it; unpacking that onto a USB stick inside 90 s is not something to count on. A2S_WAS9013_CONFIRM_MS
// (a test's) fixes the wait whatever the size.
function waitFor(size) {
    if (process.env.A2S_WAS9013_CONFIRM_MS) return CONFIRM_MS;
    var mbs = Math.ceil((Number(size) || 0) / 1048576);
    return Math.min(10 * 60 * 1000, 90 * 1000 + mbs * 6000);
}

module.exports = { waitFor: waitFor, installApp: installApp, installing: installing, getAppList: getAppList, listed: listed, interpret: interpret, appTypes: appTypes, appIds: appIds, places: places, sweep: sweep, under: under, host: HOST, port: PORT, caller: CALLER };
