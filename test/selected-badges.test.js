/* The Selected strip says what the card under the focus says (#231), against the real page script
 * (see page-harness.js). A card keeps its badges on one row, and they end in an ellipsis when a
 * language makes them long; the strip is where they can be read in full, so a badge that only the
 * card had (a beta, root, a Partner certificate) stands there too.
 * Written for the TV's Node 4.4.3: no async functions. */
'use strict';
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;

function asset(name, pkg) { return { name: name, browser_download_url: 'https://dl.test/' + name, digest: 'sha256:' + new Array(65).join('a'), package_id: pkg, app_id: pkg + '.App', package_version: '1.0.0' }; }
function catalogWith(entry, file) {
    entry.name = 'Only App'; entry.file = file; entry.variant = 'Only App'; entry.category = 'tools'; entry.description = 'The one app of this catalog.';
    return { schemaVersion: 1, providers: [{ id: 'community', ok: true, url: 'https://api.github.com/repos/x/community/releases', catalog: { schemaVersion: 1, apps: [entry] },
                                             releases: [{ assets: [asset(file, 'OnlyPkg001')], beta_assets: [{ name: file + '.beta', browser_download_url: 'https://dl.test/beta.wgt', digest: 'sha256:' + new Array(65).join('b') }] }] }] };
}
function badges(html) { var out = [], m, re = /<span class="badge [^"]*">([^<]*)<\/span>/g; while ((m = re.exec(html)) !== null) out.push(m[1]); return out; }

var cases = [
    ['a Partner certificate', catalogWith({ cert_level: 'partner' }, 'Only.wgt'), 'Partner certificate'],
    ['root', catalogWith({ flags: ['root'] }, 'Only.wgt'), 'root'],
    ['a beta', catalogWith({ beta: { file: 'Only.wgt.beta', version: '2.0.0-beta.1', sha256: new Array(65).join('b') } }, 'Only.wgt'), 'Beta 2.0.0-beta.1']
];
var WD = setTimeout(function () { fail('watchdog (10 s)'); }, 10000);
(function next(i) {
    if (i === cases.length) { clearTimeout(WD); console.log('PASS: the Selected strip carries the badges of the card under the focus'); return; }
    var c = cases[i], p = page({ catalog: c[1], installed: { A2STVStore: '0.0.0' }, storage: { 'a2s.store.settings': { showBeta: true } } });
    p.settle(function () {
        var html = p.html('page'), at = html.indexOf('class="card f'), sel = html.indexOf('id="selcard"');
        if (at < 0 || sel < 0 || sel > at) fail(c[0] + ': no Selected strip above a card');
        var onCard = badges(html.slice(at)), inStrip = badges(html.slice(sel, at));
        if (onCard.indexOf(c[2]) < 0) fail(c[0] + ': the card does not say ' + c[2] + ' (it says ' + onCard.join(', ') + ')');
        if (inStrip.indexOf(c[2]) < 0) fail(c[0] + ': the Selected strip does not say ' + c[2] + ' (it says ' + inStrip.join(', ') + ')');
        console.log('ok   ' + c[0]);
        next(i + 1);
    });
})(0);
