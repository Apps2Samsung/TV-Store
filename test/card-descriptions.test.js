/* "Descriptions on the cards" in Settings, against the real page script (see page-harness.js).
 * Off, which is how TV-Store starts: a card says the app's name and one line, and the Selected
 * strip above the rows says what the app is. On: the card says it too, as in 0.3.82.
 * Written for the TV's Node 4.4.3: no async functions. */
'use strict';
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;

var DESC = 'The one app of this catalog.';
function asset(name, pkg) { return { name: name, browser_download_url: 'https://dl.test/' + name, digest: 'sha256:' + new Array(65).join('a'), package_id: pkg, app_id: pkg + '.App', package_version: '1.0.0' }; }
var CATALOG = { schemaVersion: 1, providers: [{ id: 'community', ok: true, url: 'https://api.github.com/repos/x/community/releases',
    catalog: { schemaVersion: 1, apps: [{ name: 'Only App', file: 'Only.wgt', variant: 'Only App', category: 'tools', description: DESC }] },
    releases: [{ assets: [asset('Only.wgt', 'OnlyPkg001')] }] }] };

var cases = [['off', {}, false], ['on', { cardDesc: true }, true]];
var WD = setTimeout(function () { fail('watchdog (10 s)'); }, 10000);
(function next(i) {
    if (i === cases.length) { clearTimeout(WD); console.log('PASS: a card carries the description only when the setting is on'); return; }
    var c = cases[i], p = page({ catalog: CATALOG, installed: { A2STVStore: '0.0.0' }, storage: { 'a2s.store.settings': c[1] } });
    p.settle(function () {
        var html = p.html('page'), at = html.indexOf('class="card f'), sel = html.indexOf('id="selcard"');
        if (at < 0 || sel < 0 || sel > at) fail(c[0] + ': no Selected strip above a card');
        if (html.slice(sel, at).indexOf(DESC) < 0) fail(c[0] + ': the Selected strip does not say what the app is');
        var onCard = html.slice(at).indexOf(DESC) >= 0;
        if (onCard !== c[2]) fail(c[0] + ': the card ' + (onCard ? 'says' : 'does not say') + ' what the app is');
        console.log('ok   ' + c[0]);
        next(i + 1);
    });
})(0);
