/* TizenForge in the store (Apps2Samsung#1262), against the real page script (see page-harness.js):
 *   - the apps the catalog lists under the category "tizenforge" are not a category among the
 *     others: no chip, no row of their own on the home screen;
 *   - they stand behind one card in the Hubs row, which says how many there are;
 *   - OK on that card opens the TizenForge space: its own greeting, the way back, the apps as lines
 *     of cards, the app element marked for TizenForge's colours, and whether the Android runtime is
 *     on the TV;
 *   - RETURN leaves the space and takes the marking away;
 *   - a catalog without such apps shows no Hubs row at all. */
'use strict';
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;

function asset(name, pkg) { return { name: name, browser_download_url: 'https://dl.test/' + name, digest: 'sha256:' + new Array(65).join('a'), package_id: pkg, app_id: pkg, package_version: '1.0.0' }; }
function catalog(withForge) {
    var files = [{ file: 'Player.wgt', name: 'Player', category: 'media', pkg: 'PlayerPkg1' }];
    if (withForge) files.push({ file: 'TizenForge-Android-Runtime.tpk', name: 'Android runtime', category: 'tizenforge', pkg: 'io.github.tizenforge.atl' },
                              { file: 'TizenForge-Launcher.tpk', name: 'Launcher', category: 'tizenforge', pkg: 'io.github.tizenforge.launcher' });
    return { schemaVersion: 1, generatedAt: '2026-12-24T10:00:00Z', providers: [{ id: 'tizen-community', ok: true, url: 'https://api.github.com/repos/x/bundle/releases',
        catalog: { categories: { media: 'Media', tizenforge: 'TizenForge', other: 'Other' },
                   apps: files.map(function (f) { return { file: f.file, name: f.name, category: f.category, description: f.name + ' text', repo: 'https://github.com/TizenForge/x' }; }) },
        releases: [{ assets: files.map(function (f) { return asset(f.file, f.pkg); }) }] }] };
}
var PING = { ok: true, certReady: true, certificates: [{ name: 'PC', level: 'public' }], browser: { enabled: true }, sourceOf: {}, remembered: {}, userSettings: {} };
function count(html, what) { return html.split(what).length - 1; }
var WD = setTimeout(function () { fail('watchdog (10 s)'); }, 10000);

var p = page({ catalog: catalog(true), installed: { A2STVStore: '0.0.0', 'io.github.tizenforge.atl': '0.2.3' }, answer: function (m, path) { return path === '/ping' ? PING : null; } });
p.settle(function () {
    var html = p.html('page');
    if (html.indexOf('data-chip="tizenforge"') < 0 || html.indexOf('data-row="hubs"') < 0) fail('the Hubs row has no TizenForge card: ' + html.slice(0, 400));
    if (count(html, 'data-chip="tizenforge"') !== 1) fail('TizenForge shows as a chip or a row too');
    if (html.indexOf('data-row="tizenforge"') >= 0) fail('the TizenForge apps have a row among the categories');
    if (html.indexOf('2 apps') < 0) fail('the card does not say how many apps there are');
    if (html.indexOf('data-chip="media"') < 0 || html.indexOf('data-row="media"') < 0) fail('the other categories are gone');
    if (/\bforge\b/.test(p.el('app').className || '')) fail('the store wears TizenForge\'s colours');

    p.press('', { 'data-chip': 'tizenforge', 'data-k': 'hub:forge' });
    p.settle(function () {
        html = p.html('page');
        if (!/\bforge\b/.test(p.el('app').className)) fail('the space is not marked for its colours: ' + p.el('app').className);
        if (html.indexOf('<h1>TizenForge</h1>') < 0 || /Good (morning|afternoon|evening)/.test(html)) fail('the space shows the store\'s greeting');
        if (html.indexOf('Back to TV-Store') < 0 || count(html, 'class="chip f') !== 1) fail('the space has no way back, or the store\'s chips');
        if (html.indexOf('Tizen apps by TizenForge</span><span class="n">2</span>') < 0) fail('the heading does not name the list and its count');
        if (html.indexOf('<div class="sect grid lines">') < 0 || count(html, 'data-app="c:') !== 2) fail('the apps do not stand as lines of cards');
        if (html.indexOf('data-app="c:Player"') >= 0) fail('an app of the store stands in the space');
        if (html.indexOf('Android runtime: on this TV, version 0.2.3') < 0) fail('the space does not say the runtime is on the TV');

        p.key(10009);   // RETURN
        p.settle(function () {
            html = p.html('page');
            if (/\bforge\b/.test(p.el('app').className)) fail('RETURN left the colours on');
            if (html.indexOf('data-row="hubs"') < 0 || !/Good (morning|afternoon|evening)/.test(html)) fail('RETURN did not go back to the store');

            var q = page({ catalog: catalog(false), installed: { A2STVStore: '0.0.0' }, answer: function (m, path) { return path === '/ping' ? PING : null; } });
            q.settle(function () {
                if (q.html('page').indexOf('data-row="hubs"') >= 0) fail('a catalog without TizenForge apps shows a Hubs row');
                clearTimeout(WD);
                console.log('forge-hub tests passed');
                process.exit(0);
            });
        });
    });
});
