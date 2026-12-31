/* The drive installer and the TV's package manager (was9013.installApp, opts.platform). The TV's app
 * list is the app service's own; a native app has been seen in the package manager's list alone. So:
 * an app the package manager did not have before and has after is installed though the app list never
 * shows it (ok, not confirmed, how.platform with its place); one it had before proves nothing, and a
 * try that fails says so (how.hadBefore); without a package manager to ask nothing changes. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http');

function fail(m) { try { srv.close(); } catch (e) {} console.error('FAIL: ' + m); process.exit(1); }

var TMP = path.join(os.tmpdir(), 'a2s-usbplatform-' + process.pid + '-' + Date.now());
fs.mkdirSync(TMP);
var PORT = 29014;
var installed = false;   // set by the fake daemon's installApp: what the package manager then has
var srv = http.createServer(function (req, res) {
    var q = require('url').parse(req.url, true).query;
    if (q.func === 'getAppList') return res.end(JSON.stringify({ apps: [{ appId: 'other.App' }] }));
    installed = true;
    res.end('{ "id" : null, "req" : "installApp", "rsp" : 0 }');
});

process.env.A2S_WAS9013_PORT = String(PORT);
process.env.A2S_WAS9013_TMP = TMP;
process.env.A2S_WAS9013_CONFIRM_MS = '600';
process.env.A2S_WAS9013_CONFIRM_EVERY_MS = '40';
process.env.A2S_WAS9013_PLATFORM_GRACE_MS = '120';
var was = require('../tizen-app/service/was9013.js');
var pkgFile = path.join(TMP, 'probe.signed.tpk');
fs.writeFileSync(pkgFile, 'SIGNED');
var DRIVE = '/opt/media/USBDriveA1';

srv.listen(PORT, '127.0.0.1', function () {
    // 1. Not there before, there after, never in the app list: installed, by the package manager's word.
    installed = false;
    var started = Date.now();
    was.installApp('org.native.app', pkgFile, DRIVE, function (err, verdict, body, confirmed, how) {
        if (err || verdict !== 'ok' || confirmed !== false) fail('arrives in the package manager: ' + (err ? err.message : verdict + ' ' + confirmed));
        if (!how || how.platform !== true || how.place !== DRIVE + '/app2usb/org.native.app/shared/') fail('how: ' + JSON.stringify(how));
        if (Date.now() - started >= 600) fail('the package manager should settle it before the whole wait is over: ' + (Date.now() - started) + ' ms');

        // 2. There before as well: nothing to hold the answer against, the try fails and says why.
        var said = [];
        was.installApp('org.native.app', pkgFile, DRIVE, function (err, verdict, body, confirmed, how) {
            if (err || verdict !== 'unusable' || confirmed !== false) fail('had before: ' + (err ? err.message : verdict + ' ' + confirmed));
            if (!how || how.hadBefore !== true || how.platform) fail('had before, how: ' + JSON.stringify(how));
            if (!said.some(function (l) { return l.indexOf('already has org.native.app') >= 0; })) fail('had before, the log: ' + said.join(' | '));

            // 3. A package manager that cannot be asked: as it was, the app list alone decides.
            was.installApp('org.other.app', pkgFile, DRIVE, function (err, verdict, body, confirmed, how) {
                if (err || verdict !== 'unusable' || confirmed !== false || (how && (how.platform || how.hadBefore))) fail('cannot ask: ' + (err ? err.message : verdict + ' ' + JSON.stringify(how)));

                // 4. One that never gets the app: not installed.
                was.installApp('org.lost.app', pkgFile, DRIVE, function (err, verdict, body, confirmed, how) {
                    if (err || verdict !== 'unusable' || (how && how.platform)) fail('never arrives: ' + (err ? err.message : verdict));
                    srv.close();
                    console.log('PASS: an app the package manager gains counts as installed, one it had before does not, and without it the app list decides');
                }, { platform: function () { return { known: true, has: false, place: '' }; } });
            }, { platform: function () { throw new Error('no tizen here'); } });
        }, { platform: function () { return { known: true, has: true, place: DRIVE + '/app2usb/org.native.app/shared/' }; }, log: function (m) { said.push(m); } });
    }, { platform: function (id) { return { known: true, has: installed, place: installed ? DRIVE + '/app2usb/' + id + '/shared/' : '' }; } });
});

/* Removing an app the TV's list does not have (tvapps.removeUnlisted): the ids are asked in order and
 * the package manager says whether the app went; the TV's answer alone never counts. */
var tvapps = require('../tizen-app/service/tvapps.js');
(function () {
    function bad(m) { console.error('FAIL: ' + m); process.exit(1); }
    var sent = [], there = true;
    // 1. Goes on the second id.
    tvapps.removeUnlisted(['org.app.one', 'orgapp'], function (id, done) { sent.push(id); if (id === 'orgapp') there = false; done(null, 'uninstall completed'); },
        function () { return there; }, function (r) {
            if (r.gone !== true || sent.join(',') !== 'org.app.one,orgapp' || r.asked.join(',') !== sent.join(',')) bad('second id: ' + JSON.stringify(r) + ' ' + sent);
            // 2. Stays: every id asked, the TV's answer kept, not called gone though it said completed.
            var sent2 = [];
            tvapps.removeUnlisted(['a.b', 'a'], function (id, done) { sent2.push(id); done(null, 'uninstall completed'); }, function () { return true; }, function (r2) {
                if (r2.gone !== false || sent2.length !== 2 || r2.said !== 'uninstall completed') bad('stays: ' + JSON.stringify(r2));
                // 3. A package manager that cannot be asked again: not called gone, not called kept.
                tvapps.removeUnlisted(['a.b'], function (id, done) { done(new Error('closed')); }, function () { return null; }, function (r3) {
                    if (r3.gone !== null || r3.said !== 'closed') bad('cannot ask: ' + JSON.stringify(r3));
                    console.log('PASS: an unlisted app is removed by the package manager\'s word, id after id');
                });
            }, { everyMs: 0, looks: 2 });
        }, { everyMs: 0, looks: 2 });
})();
