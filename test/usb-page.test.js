/* The "Where to install" picker (#195) against the real page script: app.js runs in a vm with a
 * stand-in for the DOM, the platform and the service.
 *
 * With the experiment off an app's page shows no picker and an install carries no drive. The switch in
 * Settings is written down, told to the service, and still on after the page starts again. With it on
 * and a drive plugged in the page shows the picker with the TV's storage picked; OK on the drive makes
 * the button say so and the install carry its path; the next app starts at the TV's storage again.
 * Without a drive there is no picker. A .tpk is offered a drive with a word that it is untried. A file sent in from a phone or PC
 * gets the same picker, with the drive picked already when the sender asked for it, and the check in
 * Settings says what it found. */
'use strict';
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;
var SETTINGS_KEY = 'a2s.store.settings';
var DRIVE = '/opt/media/USBDriveA1';

function asset(name, pkg, version) { return { name: name, browser_download_url: 'https://dl.test/' + name, digest: 'sha256:' + new Array(65).join('a'), package_id: pkg, app_id: pkg + '.App', package_version: version }; }
function catalog() {
    return { schemaVersion: 1, providers: [
        { id: 'moonfin', ok: true, url: 'https://api.github.com/repos/moon/moonfin/releases', releases: [{ assets: [asset('Moonfin.wgt', 'MoonPkg001', '1.1.0')] }] },
        { id: 'sunfin', ok: true, url: 'https://api.github.com/repos/sun/sunfin/releases', releases: [{ assets: [asset('Sunfin.wgt', 'SunPkg0001', '2.0.0')] }] },
        { id: 'native', ok: true, url: 'https://api.github.com/repos/nat/native/releases', releases: [{ assets: [asset('Native.tpk', 'NatPkg0001', '1.0.0')] }] }
    ] };
}
var M = 'p:moonfin', S = 'p:sunfin', N = 'p:native';

function has(html, text, what) { if (html.indexOf(text) < 0) fail(what + ': "' + text + '" is not on it'); }
function hasNot(html, text, what) { if (html.indexOf(text) >= 0) fail(what + ': "' + text + '" is on it'); }
function eq(a, b, what) { if (JSON.stringify(a) !== JSON.stringify(b)) fail(what + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); }

// One page. o: { on: the switch as stored, drives: what /storages answers, pending: the file waiting,
// serviceOn: what the service's /ping says of its own copy of the switch, probe: /usb/probe's answer }.
function start(o, then) {
    var settingsPosts = [];
    var p = page({
        catalog: catalog(), installed: {}, tizen: o.tizen,
        storage: o.on === undefined ? {} : (function () { var s = {}; s[SETTINGS_KEY] = { usbInstall: o.on }; return s; })(),
        answer: function (method, path, body) {
            if (path === '/ping') return { ok: true, certReady: true, certificates: [{ name: 'PC', level: 'public' }], browser: { enabled: true }, sourceOf: {}, remembered: {}, userSettings: {}, usb: { enabled: !!o.serviceOn } };
            if (path === '/storages') return { ok: true, enabled: true, usb: o.drives || [] };
            if (path === '/settings') { settingsPosts.push(body); return { ok: true, usb: { enabled: !!(body.usb && body.usb.enabled) } }; }
            if (path === '/uploads') return { ok: true, pending: o.pending || null };
            if (path === '/usb/probe') return o.probe;
            return null;
        }
    });
    p.settingsPosts = settingsPosts;
    p.settle(function () { p.tick(function () { then(p); }); });
}
var ONE = [{ path: DRIVE, label: 'USBDriveA1', mount: true }];
function sel(html, path) { return html.indexOf('class="var f sel" tabindex="0" data-k="store:' + path + '"') >= 0; }

var tests = [];
function test(name, fn) { tests.push([name, fn]); }

test('off: no picker, and an install carries no drive', function (done) {
    start({ drives: ONE }, function (p) {
        p.press('', { 'data-app': M });
        p.settle(function () {
            hasNot(p.html('sheet'), 'Where to install', 'the sheet');
            has(p.html('sheet'), 'Install on this TV', 'the sheet');
            if (p.asked.indexOf('/storages') >= 0) fail('the drives are not asked for with the experiment off');
            p.press('', { 'data-act': 'install' });
            p.settle(function () {
                eq(p.installs.length, 1, 'installs');
                eq(p.installs[0].installPath, undefined, 'the install');
                done();
            });
        });
    });
});

test('the switch is written down, told to the service, and kept over a restart', function (done) {
    start({ drives: ONE }, function (p) {
        p.press('gear');
        has(p.html('sheet'), 'Install apps to a USB drive (experiment)', 'Settings');
        hasNot(p.html('sheet'), 'Check USB installing on this TV', 'Settings with the experiment off');
        p.press('', { 'data-opt': 'usbInstall' });
        p.settle(function () {
            eq(p.stored(SETTINGS_KEY).usbInstall, true, 'what is stored');
            eq(p.settingsPosts.filter(function (b) { return b.usb; }), [{ usb: { enabled: true } }], 'what the service was told');
            has(p.html('sheet'), 'Check USB installing on this TV', 'Settings with the experiment on');
            // The page starts again with what it stored: the experiment is still on, and the service,
            // which says its own copy is off (a wiped folder), is told again.
            start({ on: true, drives: ONE, serviceOn: false }, function (q) {
                eq(q.settingsPosts.filter(function (b) { return b.usb; }), [{ usb: { enabled: true } }], 'the service after the restart');
                q.press('', { 'data-app': M });
                q.settle(function () { has(q.html('sheet'), 'Where to install', 'the sheet after the restart'); done(); });
            });
        });
    });
});

test('on, with a drive: pick it, the button says so, the install carries its path', function (done) {
    start({ on: true, drives: ONE, serviceOn: true }, function (p) {
        eq(p.settingsPosts.filter(function (b) { return b.usb; }), [], 'nothing to tell a service that agrees');
        p.press('', { 'data-app': M });
        p.settle(function () {
            var h = p.html('sheet');
            has(h, 'Where to install', 'the sheet');
            has(h, 'USBDriveA1', 'the sheet');
            if (!sel(h, 'internal') || sel(h, DRIVE)) fail('the TV\'s storage is picked at first');
            has(h, 'Install on this TV', 'the sheet');
            hasNot(h, 'stop working while it is unplugged', 'the sheet before a drive is picked');
            p.press('', { 'data-store': DRIVE });
            h = p.html('sheet');
            if (!sel(h, DRIVE) || sel(h, 'internal')) fail('the drive is picked after OK on it');
            has(h, 'Install on the USB drive', 'the sheet');
            has(h, 'stop working while it is unplugged', 'the sheet');
            // Another app starts at the TV's storage again.
            p.press('', { 'data-act': 'close' });
            p.press('', { 'data-app': S });
            p.settle(function () {
                if (!sel(p.html('sheet'), 'internal')) fail('the next app starts at the TV\'s storage');
                p.press('', { 'data-act': 'close' });
                p.press('', { 'data-app': M });
                p.settle(function () {
                    if (!sel(p.html('sheet'), 'internal')) fail('an app opened again starts at the TV\'s storage');
                    p.press('', { 'data-store': DRIVE });
                    p.press('', { 'data-act': 'install' });
                    p.settle(function () {
                        eq(p.installs.length, 1, 'installs');
                        eq([p.installs[0].packageId, p.installs[0].installPath], ['MoonPkg001', DRIVE], 'the install');
                        done();
                    });
                });
            });
        });
    });
});

test('on, without a drive: no picker', function (done) {
    start({ on: true, drives: [], serviceOn: true }, function (p) {
        p.press('', { 'data-app': M });
        p.settle(function () {
            hasNot(p.html('sheet'), 'Where to install', 'the sheet');
            p.press('', { 'data-act': 'install' });
            p.settle(function () { eq(p.installs[0].installPath, undefined, 'the install'); done(); });
        });
    });
});

test('a .tpk is offered the drive too, with a word that it is untried', function (done) {
    start({ on: true, drives: ONE, serviceOn: true }, function (p) {
        p.press('', { 'data-app': N });
        p.settle(function () {
            has(p.html('sheet'), 'Where to install', 'the sheet of a .tpk');
            hasNot(p.html('sheet'), 'Everything goes on the drive', 'the sheet of a .tpk before the drive is picked');
            p.press('', { 'data-store': ONE[0].path });
            p.settle(function () { has(p.html('sheet'), 'Everything goes on the drive: the download, the signed copy and the app itself', 'the sheet of a .tpk with the drive picked'); has(p.html('sheet'), 'If the TV does not take the app on the drive, it is not installed', 'the sheet says nothing lands on the TV instead'); has(p.html('sheet'), 'a large one can take several minutes', 'the sheet of a .tpk says it is slow'); done(); });
        });
    });
});

function waiting(usb) { return { id: 'up1', name: 'Probe.wgt', size: 2097152, sha256: new Array(65).join('b'), from: '192.168.1.20', at: '2026-12-27T10:00:00.000Z', ids: { kind: 'wgt', appId: 'ProbePkg01.Probe', packageId: 'ProbePkg01', name: 'Probe', version: '1.0.0' }, usb: usb }; }

test('a .tpk on a set older than Tizen 5.5: no drive to pick, and a word why', function (done) {
    start({ on: true, drives: ONE, serviceOn: true, tizen: '4.0' }, function (p) {
        p.press('', { 'data-app': N });
        p.settle(function () {
            hasNot(p.html('sheet'), 'Where to install', 'the sheet of a .tpk on Tizen 4.0');
            has(p.html('sheet'), 'A TV with Tizen 4.0 cannot put a .tpk on a USB drive', 'the sheet of a .tpk on Tizen 4.0');
            done();
        });
    });
});

test('a file sent in for a USB drive: the drive is picked already, and OK installs there', function (done) {
    start({ on: true, drives: ONE, serviceOn: true, pending: waiting(true) }, function (p) {
        var h = p.html('sheet');
        has(h, 'A file arrived from a phone or PC', 'the upload sheet');
        has(h, 'Where to install', 'the upload sheet');
        if (!sel(h, DRIVE)) fail('the drive the sender asked for is picked');
        has(h, 'Install on the USB drive', 'the upload sheet');
        p.press('', { 'data-act': 'upinstall' });
        p.settle(function () {
            eq(p.installs.length, 1, 'installs');
            eq([p.installs[0].upload, p.installs[0].installPath], ['up1', DRIVE], 'the install');
            done();
        });
    });
});

test('a file sent in to be installed on the drive right away: no question, it installs there', function (done) {
    var w = waiting(true); w.auto = true;
    start({ on: true, drives: ONE, serviceOn: true, pending: w }, function (p) {
        p.settle(function () {
            eq(p.installs.length, 1, 'installs');
            eq([p.installs[0].upload, p.installs[0].installPath], ['up1', DRIVE], 'the install');
            hasNot(p.html('sheet'), 'A file arrived from a phone or PC', 'the screen');
            // The drive was pulled in between: the usual question, and nothing installs unasked.
            start({ on: true, drives: [], serviceOn: true, pending: w }, function (q) {
                q.settle(function () {
                    eq(q.installs.length, 0, 'installs without a drive');
                    has(q.html('sheet'), 'A file arrived from a phone or PC', 'the screen without a drive');
                    done();
                });
            });
        });
    });
});

test('a file sent in without the wish: the picker stands on the TV\'s storage', function (done) {
    start({ on: true, drives: ONE, serviceOn: true, pending: waiting(false) }, function (p) {
        var h = p.html('sheet');
        has(h, 'Where to install', 'the upload sheet');
        if (!sel(h, 'internal')) fail('the TV\'s storage is picked');
        p.press('', { 'data-act': 'upinstall' });
        p.settle(function () { eq(p.installs[0].installPath, undefined, 'the install'); done(); });
    });
});

test('a file sent in for a USB drive, experiment off or no drive: the sheet says why not', function (done) {
    start({ drives: ONE, pending: waiting(true) }, function (p) {
        hasNot(p.html('sheet'), 'Where to install', 'the upload sheet');
        has(p.html('sheet'), 'installing to a USB drive is off on this TV', 'the upload sheet');
        start({ on: true, drives: [], serviceOn: true, pending: waiting(true) }, function (q) {
            hasNot(q.html('sheet'), 'Where to install', 'the upload sheet');
            has(q.html('sheet'), 'no drive is plugged in', 'the upload sheet');
            q.press('', { 'data-act': 'upinstall' });
            q.settle(function () { eq(q.installs[0].installPath, undefined, 'the install'); done(); });
        });
    });
});

test('the check in Settings says what it found', function (done) {
    start({ on: true, drives: ONE, serviceOn: true, probe: { ok: true, status: 200, length: 812, error: null, drives: ONE } }, function (p) {
        p.press('gear');
        p.press('', { 'data-act': 'usbcheck' });
        p.settle(function () {
            has(p.html('sheet'), 'installer answered TV-Store. Drives found: USBDriveA1.', 'Settings after the check');
            start({ on: true, drives: [], serviceOn: true, probe: { ok: false, status: null, length: 0, error: 'connect ECONNREFUSED 127.0.0.1:9013', drives: [] } }, function (q) {
                q.press('gear');
                q.press('', { 'data-act': 'usbcheck' });
                q.settle(function () {
                    has(q.html('sheet'), 'did not answer TV-Store (connect ECONNREFUSED 127.0.0.1:9013)', 'Settings after a check that failed');
                    has(q.html('sheet'), 'No drive found', 'Settings after a check that failed');
                    done();
                });
            });
        });
    });
});

var WD = setTimeout(function () { fail('watchdog (30 s)'); }, 30000);
(function next(i) {
    if (i === tests.length) { clearTimeout(WD); console.log('usb-page: ' + tests.length + ' tests passed'); return; }
    tests[i][1](function () { console.log('ok   ' + tests[i][0]); next(i + 1); });
})(0);
