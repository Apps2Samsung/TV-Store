/* Beta versions (#168, the rules of Apps2Samsung#1191 and tizen-community-packages#314):
 *   - the service indexes a beta file under its own URL, with the hash of the catalog's `beta`
 *     block, as the stable file it installs over; a block that points elsewhere is no beta;
 *   - the page offers a beta only with "Show beta versions" on: a label on the card, Stable or Beta
 *     on the app's page with Stable selected, and the beta's URL in the install it asks for;
 *   - a TV on the stable version is never offered a beta as an update, a TV on the beta line is
 *     offered the next beta, and TV-Store itself is offered its own beta.
 * ES5, runs on Node 4.4.3 too. */
'use strict';
var scan = require('../tizen-app/service/catalog.js').scan;
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;

var SHA = new Array(65).join('a'), SHB = new Array(65).join('b'), SHC = new Array(65).join('c');
var BASE = 'https://github.com/Apps2Samsung/tizen-community-packages/releases/download/community-1/';

// ---- the service's index ----------------------------------------------------------------------
var community = { id: 'community', url: 'https://api.github.com/repos/Apps2Samsung/tizen-community-packages/releases', catalog: { apps: [
    { name: 'Overscan', file: 'Overscan.wgt', repo: 'dev/overscan', version: '1.4.2', cert_level: 'partner', beta: { file: 'Overscan.wgt.beta', sha256: SHB, version: '1.5.0' } },
    { name: 'Elsewhere', file: 'Elsewhere.wgt', repo: 'dev/elsewhere', version: '1.0.0', beta: { file: 'Overscan.wgt.beta', sha256: SHC, version: '2.0.0' } },
    { name: 'Missing', file: 'Missing.wgt', repo: 'dev/missing', version: '1.0.0', beta: { file: 'Missing.wgt.beta', sha256: SHC, version: '2.0.0' } }
] }, releases: [{
    assets: [{ name: 'Overscan.wgt', browser_download_url: BASE + 'Overscan.wgt', digest: 'sha256:' + SHA }, { name: 'Elsewhere.wgt', browser_download_url: BASE + 'Elsewhere.wgt', digest: 'sha256:' + SHA },
             { name: 'Missing.wgt', browser_download_url: BASE + 'Missing.wgt', digest: 'sha256:' + SHA }],
    beta_assets: [{ name: 'Overscan.wgt.beta', browser_download_url: BASE + 'Overscan.wgt.beta', digest: 'sha256:' + SHC }]
}] };
var own = { id: 'moonfin', url: 'https://api.github.com/repos/x/moonfin/releases', releases: [{ assets: [
    { name: 'Moonfin.wgt', browser_download_url: 'https://dl.test/Moonfin.wgt', digest: 'sha256:' + SHA, beta: { name: 'Moonfin.wgt', browser_download_url: 'https://dl.test/pre/Moonfin.wgt', digest: 'sha256:' + SHB, package_version: '1.2.0' } }
] }] };
var s = scan({ providers: [community, own] });
if (s.index[BASE + 'Overscan.wgt.beta'] !== SHB) fail('the bundle beta is indexed with the hash of its block: ' + s.index[BASE + 'Overscan.wgt.beta']);
if (s.files[BASE + 'Overscan.wgt.beta'] !== 'Overscan.wgt') fail('the bundle beta goes by the stable file\'s name: ' + s.files[BASE + 'Overscan.wgt.beta']);
if (s.levels[BASE + 'Overscan.wgt.beta'] !== 'partner') fail('the bundle beta has the stable file\'s certificate level');
if (s.keys[BASE + 'Overscan.wgt.beta'] !== s.keys[BASE + 'Overscan.wgt'] || !s.keys[BASE + 'Overscan.wgt']) fail('the bundle beta has the stable file\'s key: ' + s.keys[BASE + 'Overscan.wgt.beta']);
if (s.index[BASE + 'Overscan.wgt'] !== SHA) fail('the stable file keeps its own hash');
if (Object.keys(s.index).length !== 6) fail('a block that points elsewhere, or at a file the release does not have, is no beta: ' + Object.keys(s.index).join(' '));
if (s.index['https://dl.test/pre/Moonfin.wgt'] !== SHB || s.files['https://dl.test/pre/Moonfin.wgt'] !== 'Moonfin.wgt') fail('a provider\'s own beta is indexed with its digest');

// ---- the page -----------------------------------------------------------------------------------
function asset(name, pkg, version) {
    return { name: name, browser_download_url: 'https://dl.test/' + name, digest: 'sha256:' + SHA, package_id: pkg, app_id: pkg + '.App', package_version: version };
}
function provider(id, name, pkg, version, beta) {
    var a = asset(name, pkg, version);
    if (beta) a.beta = { name: name, browser_download_url: 'https://dl.test/pre/' + name, digest: 'sha256:' + SHB, package_id: pkg, app_id: pkg + '.App', package_version: beta };
    return { id: id, ok: true, url: 'https://api.github.com/repos/x/' + id + '/releases', releases: [{ assets: [a] }] };
}
var CATALOG = { schemaVersion: 1, generatedAt: '2026-11-29T10:00:00Z', providers: [provider('moonfin', 'Moonfin.wgt', 'MoonPkg001', '1.1.0', '1.2.0'), provider('tizentube', 'TizenTube.wgt', 'TubePkg001', '2.0.0')] };
var PING = { ok: true, certReady: true, certificates: [{ name: 'PC', level: 'public' }], browser: { enabled: true }, sourceOf: {}, remembered: {}, userSettings: {}, selfUpdate: null };
var WD = setTimeout(function () { fail('watchdog (20 s)'); }, 20000);
function open(installed, showBeta, catalog, then) {
    var p = page({ catalog: catalog || CATALOG, installed: installed, storage: showBeta ? { 'a2s.store.settings': { showBeta: true } } : {}, answer: function (method, path) { return path === '/ping' ? PING : null; } });
    p.settle(function () { then(p); });
}
function card(p) { var h = p.html('page'), i = h.indexOf('data-app="p:moonfin"'); return h.slice(i, h.indexOf('</div></div>', i)); }

// 1. The switch off: no label, no choice, and a TV between the stable version and the beta has no update.
open({ MoonPkg001: '1.1.5' }, false, null, function (p) {
    if (card(p).indexOf('Beta') >= 0) fail('a beta shows with the switch off: ' + card(p));
    if (card(p).indexOf('Update') >= 0) fail('an update is offered with the switch off');
    p.press('', { 'data-app': 'p:moonfin' });
    if (p.html('sheet').indexOf('data-ch=') >= 0) fail('Stable or Beta is offered with the switch off');
    stable();
});
// 2. The switch on, the TV on the stable version: the label, Stable selected, no update; Beta installs the beta.
function stable() {
    open({ MoonPkg001: '1.1.0' }, true, null, function (p) {
        if (card(p).indexOf('Beta 1.2.0') < 0) fail('no Beta label on the card: ' + card(p));
        if (card(p).indexOf('Update') >= 0) fail('a TV on the stable version is offered the beta as an update');
        p.press('', { 'data-app': 'p:moonfin' });
        var sh = p.html('sheet');
        if (!/class="var f sel"[^>]*data-ch="stable"/.test(sh) || /class="var f sel"[^>]*data-ch="beta"/.test(sh)) fail('Stable is not what is selected: ' + sh.slice(sh.indexOf('chans'), sh.indexOf('chans') + 400));
        if (sh.indexOf('>Reinstall<') < 0) fail('with Stable selected the button is not the stable install');
        p.press('', { 'data-ch': 'beta' });
        sh = p.html('sheet');
        if (!/class="var f sel"[^>]*data-ch="beta"/.test(sh) || sh.indexOf('Update to v1.2.0 (beta)') < 0) fail('Beta is not selected, or the button does not say so');
        p.press('', { 'data-act': 'install' });
        p.settle(function () {
            if (p.installs.length !== 1 || p.installs[0].url !== 'https://dl.test/pre/Moonfin.wgt' || p.installs[0].file !== 'Moonfin.wgt' || p.installs[0].packageId !== 'MoonPkg001') fail('Beta did not install the beta as the stable file: ' + JSON.stringify(p.installs));
            line();
        });
    });
}
// 3. The TV on the beta line (an earlier beta): the update is the beta, and Beta is what is selected.
function line() {
    open({ MoonPkg001: '1.1.5' }, true, null, function (p) {
        if (card(p).indexOf('Update') < 0) fail('a TV on the beta line is not offered the next beta');
        p.press('', { 'data-app': 'p:moonfin' });
        var sh = p.html('sheet');
        if (!/class="var f sel"[^>]*data-ch="beta"/.test(sh) || sh.indexOf('Update to v1.2.0 (beta)') < 0) fail('on the beta line, Beta is not selected');
        p.press('', { 'data-ch': 'stable' });
        if (p.html('sheet').indexOf('Go back to v1.1.0') < 0) fail('Stable on the beta line does not say it goes back');
        p.press('', { 'data-act': 'install' });
        p.settle(function () {
            if (p.installs.length !== 1 || p.installs[0].url !== 'https://dl.test/Moonfin.wgt') fail('Stable did not install the stable file: ' + JSON.stringify(p.installs));
            self();
        });
    });
}
// 4. TV-Store itself: its beta is asked about with the switch on, and not with it off.
function self() {
    var cat = JSON.parse(JSON.stringify(CATALOG));
    cat.providers.push(provider('tvstore', 'TV-Store.wgt', 'A2STVStore', '1.0.0', '1.1.0'));
    open({ A2STVStore: '1.0.0' }, false, cat, function (p) {
        if (p.html('pop')) fail('TV-Store asks about its beta with the switch off: ' + p.html('pop'));
        open({ A2STVStore: '1.0.0' }, true, cat, function (p) {
            if (p.html('pop').indexOf('TV-Store v1.1.0 (beta) is out') < 0) fail('TV-Store does not ask about its own beta: ' + p.html('pop'));
            p.press('', { 'data-act': 'selfnow' });
            p.settle(function () {
                if (p.installs.length !== 1 || p.installs[0].url !== 'https://dl.test/pre/TV-Store.wgt' || p.installs[0].toVersion !== '1.1.0' || p.installs[0].selfUpdate !== true) fail('Update now did not install TV-Store\'s beta: ' + JSON.stringify(p.installs));
                bundle();
            });
        });
    });
}
// 5. The community bundle: the block on the stable file's entry and the release's beta files.
function bundle() {
    var c = JSON.parse(JSON.stringify(community));
    c.ok = true;
    c.catalog.apps.forEach(function (e, i) { e.category = 'media'; e.package_id = 'BundlePkg' + i; e.app_id = 'BundlePkg' + i + '.App'; });
    open({}, true, { schemaVersion: 1, generatedAt: '2026-11-29T10:00:00Z', providers: [c] }, function (p) {
        var h = p.html('page');
        function cardOf(name) { var i = h.indexOf('data-app="c:' + name + '"'); if (i < 0) fail('no card for ' + name); return h.slice(i, h.indexOf('</div></div>', i)); }
        if (cardOf('Overscan').indexOf('Beta 1.5.0') < 0) fail('the bundle beta has no label: ' + cardOf('Overscan'));
        if (cardOf('Elsewhere').indexOf('Beta') >= 0 || cardOf('Missing').indexOf('Beta') >= 0) fail('a block that points elsewhere, or at a file the release does not have, shows as a beta');
        p.press('', { 'data-app': 'c:Overscan' });
        p.press('', { 'data-ch': 'beta' });
        p.press('', { 'data-act': 'install' });
        p.settle(function () {
            if (p.installs.length !== 1 || p.installs[0].url !== BASE + 'Overscan.wgt.beta' || p.installs[0].file !== 'Overscan.wgt') fail('the bundle beta is not installed as the stable file: ' + JSON.stringify(p.installs));
            (function () {
                clearTimeout(WD);
                console.log('PASS: beta versions');
                console.log('  the service indexes a beta under its own URL as the stable file, with the hash of its block');
                console.log('  off: nothing of a beta shows; on: a label, Stable or Beta with Stable selected, the beta installs as the stable file');
                console.log('  a TV on the stable version is not offered a beta, a TV on the beta line is, and Stable goes back');
                console.log('  TV-Store asks about its own beta with the switch on');
                process.exit(0);
            })();
        });
    });
}
