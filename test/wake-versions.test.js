/* The versions on the TV are read again when TV-Store comes back to the front, against the real
 * page script (see page-harness.js): an app that was updated from another app while TV-Store sat
 * in the background (Vetro updating itself, say) no longer keeps its old version and its Update. */
'use strict';
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;

function asset(name, pkg, version) {
    return { name: name, browser_download_url: 'https://dl.test/' + name, digest: 'sha256:' + new Array(65).join('a'), package_id: pkg, app_id: pkg + '.App', package_version: version };
}
function provider(id, name, pkg, version) { return { id: id, ok: true, url: 'https://api.github.com/repos/x/' + id + '/releases', releases: [{ assets: [asset(name, pkg, version)] }] }; }
var CATALOG = { schemaVersion: 1, generatedAt: '2026-11-24T10:00:00Z', providers: [provider('moonfin', 'Moonfin.wgt', 'MoonPkg001', '1.1.0'), provider('litefin', 'Litefin.wgt', 'LitePkg001', '1.0.0')] };
var SETTINGS = 'a2s.store.settings';

var WD = setTimeout(function () { fail('watchdog (10 s)'); }, 10000);
var tv = { A2STVStore: '0.0.0', MoonPkg001: '1.0.0', LitePkg001: '1.0.0' }, sent = [], storage = {};
storage[SETTINGS] = { autoUpdateApps: false };
var p = page({
    catalog: CATALOG, installed: tv, storage: storage,
    answer: function (method, path, body) { if (path === '/install') { sent.push(body.packageId); return { ok: true, result: { packageId: body.packageId, appId: body.appId } }; } return null; }
});
function moon() { var s = p.app('p:moonfin'); return JSON.stringify(s); }
p.settle(function () {
    p.tick(function () {
        var before = moon();
        if (before.indexOf('1.0.0') < 0) fail('the app does not show with the version on the TV: ' + before);
        // Another app updates it while TV-Store is in the background; then TV-Store comes back.
        tv.MoonPkg001 = '1.1.0';
        p.tick(function () {
            if (moon() !== before) fail('the test wants a page that does not read the TV at every tick');
            p.wake();
            p.settle(function () {
                p.tick(function () {
                    var after = moon();
                    if (after.indexOf('1.0.0') >= 0 || after.indexOf('1.1.0') < 0) fail('back in front, the app still shows the old version: ' + after);
                    if (sent.length) fail('something was installed: ' + sent.join(', '));
                    clearTimeout(WD);
                    console.log('PASS');
                    console.log('  an app updated from elsewhere shows its new version when TV-Store comes back to the front');
                    process.exit(0);
                });
            });
        });
    });
});
