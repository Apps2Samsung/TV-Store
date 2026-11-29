/* What the store page is built as (#126), against the real page script (see page-harness.js):
 *   - what TV-Store says about its own version is asked in the middle of the screen, not in a notice;
 *   - one category (Show all) has its heading above the list, and the list holds lines of cards only;
 *   - the list is put back where it stood when the same list is built again, and not when another
 *     list takes its place (Show all from a row further down opened the category moved up);
 *   - an app without an icon in the catalog shows the icon it has on the TV once it is installed,
 *     and so does an app on the TV that is not in the catalog. */
'use strict';
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;
var VERSION = /var VERSION = '([^']+)'/.exec(require('fs').readFileSync(require('path').join(__dirname, '..', 'tizen-app', 'js', 'app.js'), 'utf8'))[1];

function asset(name, pkg, version) {
    return { name: name, browser_download_url: 'https://dl.test/' + name, digest: 'sha256:' + new Array(65).join('a'), package_id: pkg, app_id: pkg + '.App', package_version: version };
}
function provider(id, name, pkg, version) { return { id: id, ok: true, url: 'https://api.github.com/repos/x/' + id + '/releases', releases: [{ assets: [asset(name, pkg, version)] }] }; }
var WITH_ICON = provider('litefin', 'Litefin.wgt', 'LitePkg001', '1.0.0');
WITH_ICON.releases[0].assets[0].icon = 'https://dl.test/litefin.png';
WITH_ICON.releases[0].assets[0].icon_digest = 'sha256:' + new Array(65).join('b');
var CATALOG = { schemaVersion: 1, generatedAt: '2026-11-24T10:00:00Z', providers: [provider('moonfin', 'Moonfin.wgt', 'MoonPkg001', '1.1.0'), provider('tizentube', 'TizenTube.wgt', 'TubePkg001', '2.0.0'), WITH_ICON] };
var PING = { ok: true, certReady: true, certificates: [{ name: 'PC', level: 'public' }], browser: { enabled: true }, sourceOf: {}, remembered: {}, userSettings: {},
             selfUpdate: { from: VERSION, to: '9.9.9', lines: [] } };

function count(html, what) { return html.split(what).length - 1; }
var WD = setTimeout(function () { fail('watchdog (10 s)'); }, 10000);
var INSTALLED = { A2STVStore: '0.0.0', MoonPkg001: '1.1.0', LitePkg001: '1.0.0', OtherPkg01: '3.0.0' };
var p = page({
    catalog: CATALOG, installed: INSTALLED,
    icons: { MoonPkg001: '/opt/usr/apps/MoonPkg001/shared/res/moon fin.png', LitePkg001: '/opt/usr/apps/LitePkg001/shared/res/icon.png', OtherPkg01: '/opt/usr/apps/OtherPkg01/shared/res/icon.png', A2STVStore: 'icon.png' },
    tvApps: [{ id: 'OtherPkg01.App', title: 'Other', version: '3.0.0', size: 1000, removable: true }],
    answer: function (method, path) { return path === '/ping' ? PING : null; }
});
p.settle(function () {
    var html = p.html('page'), pop = p.html('pop');
    // A self-update that did not land: asked in the middle of the screen, with one answer, and the
    // greeting stays where it is.
    if (pop.indexOf('did not land') < 0 || pop.indexOf('data-act="selflater"') < 0 || count(pop, '<button') !== 1) fail('an update that did not land is not asked about with one answer: ' + pop);
    if (p.el('pop').className !== 'pop on') fail('the question does not show');
    if (html.indexOf('class="notice') >= 0) fail('the store still shows a notice about TV-Store itself');
    if (!/Good (morning|afternoon|evening)/.test(html)) fail('the greeting made way for a notice');
    // Icons: the catalog's own where it has one, else the one on the TV.
    var moon = html.slice(html.indexOf('data-app="p:moonfin"')), lite = html.slice(html.indexOf('data-app="p:litefin"')), tube = html.slice(html.indexOf('data-app="p:tizentube"'));
    moon = moon.slice(0, moon.indexOf('class="nm"')); lite = lite.slice(0, lite.indexOf('class="nm"')); tube = tube.slice(0, tube.indexOf('class="nm"'));
    if (moon.indexOf('src="file:///opt/usr/apps/MoonPkg001/shared/res/moon%20fin.png"') < 0) fail('an installed app without a catalog icon does not show the TV\'s: ' + moon);
    if (lite.indexOf('/icon/' + new Array(65).join('b')) < 0 || lite.indexOf('file://') >= 0) fail('an app with a catalog icon must show that one: ' + lite);
    if (tube.indexOf('<img') >= 0) fail('an app that is not on the TV and has no catalog icon shows an image: ' + tube);

    // Where the list stands: the harness keeps one element per id, so what the page writes to the
    // list's scrollTop is what it puts back; a list that is new starts at 0 on a TV by itself.
    var rowsEl = p.el('rows'), top = 262, put = [];
    Object.defineProperty(rowsEl, 'scrollTop', { get: function () { return top; }, set: function (v) { put.push(v); top = v; } });
    p.press('', { 'data-act': 'selflater' });
    if (p.el('pop').className !== 'pop' || p.html('pop')) fail('OK left the question standing');
    // The same list built again (an app went off the TV meanwhile): back where it stood.
    delete INSTALLED.LitePkg001;
    p.wake();
    p.settle(function () {
        html = p.html('page');
        if (put.length !== 1 || put[0] !== 262) fail('the same list built again was not put back where it stood: ' + JSON.stringify(put));
        put.length = 0;
        if (p.html('pop')) fail('the question came back after it was answered');
        if (p.asked.indexOf('/selfupdate/ack') < 0) fail('OK did not put the marker away');

        // One category: its heading above the list, the list lines of cards only.
        p.press('', { 'data-chip': 'media' });
        p.settle(function () {
            html = p.html('page');
            var head = html.indexOf('<div class="shead">'), rows = html.indexOf('id="rows"'), lines = html.indexOf('<div class="sect grid lines">');
            if (head < 0 || rows < 0 || lines < 0) fail('one category did not show as a grid: ' + html.slice(0, 300));
            if (!(head < rows && rows < lines)) fail('the heading of one category is not above its list');
            if (count(html, 'class="shead"') !== 1) fail('one category must have one heading, has ' + count(html, 'class="shead"'));
            if (html.indexOf('Media servers &amp; players</span><span class="n">2</span>') < 0) fail('the heading does not name the category and its count');
            if (put.length) fail('one category was moved to where the rows stood: ' + JSON.stringify(put));

            // On the TV: an app that is not in the catalog shows its own icon too.
            p.press('tabTv');
            p.settle(function () {
                html = p.html('page');
                var other = html.slice(html.indexOf('data-tvapp="tvapp:OtherPkg01.App"'));
                if (html.indexOf('data-tvapp="tvapp:OtherPkg01.App"') < 0) fail('the app that is not in the catalog is not listed');
                if (other.slice(0, other.indexOf('class="txt"')).indexOf('src="file:///opt/usr/apps/OtherPkg01/shared/res/icon.png"') < 0) fail('an app that is not in the catalog does not show its icon on the TV');
                if (html.indexOf('<!--panel-->') >= 0) fail('the place of the panel was left in the page');
                if (html.indexOf('id="tvpanel"') < 0) fail('the On the TV page has no panel');
                if (html.indexOf('src="icon.png"') >= 0 || html.indexOf('file://icon.png') >= 0) fail('a path that is not absolute was used as an icon');
                landed();
            });
        });
    });
});
// A self-update that landed: said in a toast and put away, no notice. One that was followed by
// another update (the marker names neither this version nor the one that sent it): nothing at all.
function landed() {
    function with_(mark, then) {
        var q = page({ catalog: CATALOG, installed: { A2STVStore: '0.0.0' }, answer: function (method, path) { if (path !== '/ping') return null; var g = JSON.parse(JSON.stringify(PING)); g.selfUpdate = mark; return g; } });
        q.settle(function () { then(q, q.html('page')); });
    }
    with_({ from: '0.0.1', to: VERSION, lines: [] }, function (q, html) {
        if (html.indexOf('class="notice') >= 0) fail('an update that landed still shows a notice');
        if (q.el('toast').textContent !== 'TV-Store updated itself to v' + VERSION + '.') fail('an update that landed is not said in the toast: ' + q.el('toast').textContent);
        if (q.asked.indexOf('/selfupdate/ack') < 0) fail('an update that landed was not put away');
        with_({ from: '0.0.1', to: '0.0.2', lines: [] }, function (q, html) {
            if (html.indexOf('class="notice') >= 0 || q.el('toast').textContent) fail('a marker of an update that was followed by another says something');
            if (q.asked.indexOf('/selfupdate/ack') < 0) fail('a marker of an update that was followed by another was not put away');
            newer();
        });
    });
}
// A newer TV-Store in the catalog: asked once, in the middle of the screen. Update now installs it
// as a self-update, Later holds for that version.
function newer() {
    var cat = JSON.parse(JSON.stringify(CATALOG));
    cat.providers.push(provider('tvstore', 'TV-Store.wgt', 'A2STVStore', '9.9.9'));
    function open(then) {
        var g = JSON.parse(JSON.stringify(PING)); g.selfUpdate = null;
        var q = page({ catalog: cat, installed: { A2STVStore: '0.0.0' }, answer: function (method, path) { return path === '/ping' ? g : null; } });
        q.settle(function () { then(q); });
    }
    open(function (q) {
        var pop = q.html('pop');
        if (pop.indexOf('TV-Store v9.9.9 is out') < 0 || pop.indexOf('data-act="selfnow"') < 0 || pop.indexOf('data-act="selflater"') < 0 || count(pop, '<button') !== 2) fail('a newer TV-Store is not asked about with Update now and Later: ' + pop);
        if (q.html('page').indexOf('class="notice') >= 0) fail('a newer TV-Store still shows as a notice');
        q.press('', { 'data-act': 'selfnow' });
        q.settle(function () {
            if (q.installs.length !== 1 || q.installs[0].packageId !== 'A2STVStore' || q.installs[0].selfUpdate !== true || q.installs[0].toVersion !== '9.9.9') fail('Update now did not start the self-update: ' + JSON.stringify(q.installs));
            if (q.html('pop')) fail('the question stayed after Update now');
            open(function (q) {
                q.press('', { 'data-act': 'selflater' });
                if (q.html('pop')) fail('Later left the question standing');
                // Its own page has the Update button too, with "Update TV-Store automatically" off.
                q.press('', { 'data-app': 'p:tvstore' });
                var sh = q.html('sheet'), btn = sh.slice(sh.indexOf('data-act="install"'));
                if (sh.indexOf('data-act="install"') < 0 || btn.slice(0, btn.indexOf('</button>')).indexOf('Update to v9.9.9') < 0 || / disabled/.test(btn.slice(0, btn.indexOf('>')))) fail('TV-Store\'s own page has no Update button without the switch: ' + btn.slice(0, 200));
                if (sh.indexOf('from a phone or PC') >= 0 && sh.indexOf('another package id') >= 0) fail('TV-Store\'s own page still sends the user to a phone or PC');
                q.key(10009);
                q.wake();
                q.settle(function () {
                    if (q.html('pop')) fail('the question came back after Later');
                    if (q.installs.length) fail('Later installed something');
                    (function () {
                clearTimeout(WD);
                console.log('PASS');
                console.log('  an update of TV-Store that landed is said in a toast, not in a notice');
                console.log('  a newer TV-Store is asked about once: Update now installs it, Later holds for that version');
                console.log('  an update of TV-Store that did not land is asked about in the middle of the screen, with one answer');
                console.log('  one category has its heading above a list of lines of cards');
                console.log('  a list built again stands where it stood, another list starts at its top');
                console.log('  apps without a catalog icon show the one they have on the TV');
                process.exit(0);
                    })();
                });
            });
        });
    });
}
