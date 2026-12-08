/* Recently added and recently updated (#178), against the real page script (see page-harness.js):
 *   - an app is as new as the first of its files (`added`, YYYY-MM-DD): a new variant does not
 *     make an old app new, and a file without a date, or with something that is no date, is old;
 *   - "Recently added" holds the newest ten, newest first and by name within a day, and is left
 *     out when no app has a date;
 *   - "New" counts 14 days back from the day the catalog was signed, not from the TV's clock;
 *   - "Recently updated" goes by the bundle a file was last uploaded to (community-<n> in its
 *     download), skips what "Recently added" shows, and is left out when every file is from one
 *     bundle;
 *   - the manifest providers have neither and stay out of both rows. */
'use strict';
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;

var HASH = 'sha256:' + new Array(65).join('a');
function file(name, rel, added, group) {
    var pkg = (name.replace(/[^A-Za-z0-9]/g, '') + '0000000000').slice(0, 10);
    var e = { file: name + '.wgt', name: name, category: 'media', variant: name, version: '1.0.0', package_id: pkg, app_id: pkg + '.App' };
    if (added !== undefined) e.added = added;
    if (group) e.group = group;
    return { entry: e, asset: { name: name + '.wgt', browser_download_url: 'https://github.com/Apps2Samsung/tizen-community-packages/releases/download/community-' + rel + '/' + name + '.wgt', digest: HASH, package_id: pkg, app_id: pkg + '.App', package_version: '1.0.0' } };
}
function catalog(files, at) {
    return { schemaVersion: 1, generatedAt: at || '2026-12-08T17:00:00Z', providers: [
        { id: 'tizen-community', ok: true, url: 'https://api.github.com/repos/Apps2Samsung/tizen-community-packages/releases',
          catalog: { apps: files.map(function (f) { return f.entry; }) }, releases: [{ assets: files.map(function (f) { return f.asset; }) }] },
        { id: 'moonfin', ok: true, url: 'https://api.github.com/repos/x/moonfin/releases', releases: [{ assets: [{ name: 'Moonfin.wgt', browser_download_url: 'https://github.com/x/moonfin/releases/download/community-2000/Moonfin.wgt', digest: HASH, package_id: 'MoonPkg001', app_id: 'MoonPkg001.App', package_version: '1.1.0', added: '2026-12-08' }] }] }
    ] };
}
// The apps of one row, in the order the row shows them; null when the page has no such row.
function row(html, id) {
    var at = html.indexOf('data-row="' + id + '"');
    if (at < 0) return null;
    var end = html.indexOf('<div class="sect', at), part = html.slice(at, end < 0 ? html.length : end), out = [], re = /data-app="c:([^"]+)"/g, m;
    while ((m = re.exec(part))) out.push(m[1]);
    return out;
}
function cardOf(html, id, name) {
    var at = html.indexOf('data-k="card:' + id + ':c:' + name + '"');
    if (at < 0) fail('no card of ' + name + ' in ' + id);
    return html.slice(at, html.indexOf('</div></div>', at));
}
function eq(a, b, what) { if (JSON.stringify(a) !== JSON.stringify(b)) fail(what + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); }
function open(cat, installed, then) {
    var p = page({ catalog: cat, installed: installed || { A2STVStore: '0.0.0' } });
    p.settle(function () { then(p.html('page'), p); });
}

var tests = [];
function test(name, fn) { tests.push([name, fn]); }

test('the newest apps, newest first, by name within a day', function (done) {
    var files = [
        file('Old', 995, '2026-01-10'), file('Zeta', 1010, '2026-12-01'), file('Alpha', 1010, '2026-12-01'), file('Newest', 1014, '2026-12-07'),
        file('NoDate', 995), file('BadDate', 995, '07-12-2026'), file('NoDay', 995, '2026-13-45'), file('Stamp', 995, '2026-12-07T10:00:00Z'), file('Number', 995, 20261207),
        // A new variant of an old app, and an app with one file that has no date.
        file('GroupOld', 995, '2026-02-01', 'Grouped'), file('GroupNew', 1014, '2026-12-08', 'Grouped'),
        file('HalfA', 995, '2026-12-08', 'Half'), file('HalfB', 995, undefined, 'Half')
    ];
    open(catalog(files), null, function (html) {
        eq(row(html, 'recent-added'), ['Newest', 'Alpha', 'Zeta', 'Grouped', 'Old'], 'Recently added');
        if (html.indexOf('<span class="t">Recently added</span><span class="n">5</span>') < 0) fail('the row has no heading with its count');
        if (!(html.indexOf('data-row="recent-added"') < html.indexOf('data-row="media"'))) fail('the row does not stand before the categories');
        // New: Newest (1 day), Alpha and Zeta (7 days); not Old, and not the old app with a new variant.
        ['Newest', 'Alpha', 'Zeta'].forEach(function (n) { if (cardOf(html, 'recent-added', n).indexOf('b-new') < 0) fail(n + ' has no New badge'); if (cardOf(html, 'media', n).indexOf('b-new') < 0) fail(n + ' has no New badge in its category'); });
        ['Old', 'Grouped'].forEach(function (n) { if (cardOf(html, 'recent-added', n).indexOf('b-new') >= 0) fail(n + ' has a New badge'); });
        if (cardOf(html, 'media', 'Half').indexOf('b-new') >= 0) fail('an app with a file without a date is new');
        // Updated: what is above the oldest bundle and not in the row above. Grouped is there already.
        eq(row(html, 'recent-updated'), null, 'Recently updated next to a row that holds all of it');
        if (html.indexOf('data-k="card:recent-added:p:moonfin"') >= 0 || html.indexOf('data-k="card:recent-updated:p:moonfin"') >= 0) fail('a manifest provider is in a row');
        done();
    });
});

test('ten at most, and the rest of what changed goes to Recently updated', function (done) {
    var files = [], n;
    for (n = 1; n <= 12; n++) files.push(file('App' + (n < 10 ? '0' : '') + n, 1000 + n, '2026-11-' + (n < 10 ? '0' : '') + n));
    files.push(file('Base', 995, '2026-01-01'), file('Changed', 1020, '2026-01-02'), file('Other', 1020, '2026-01-02'));
    open(catalog(files), null, function (html) {
        eq(row(html, 'recent-added'), ['App12', 'App11', 'App10', 'App09', 'App08', 'App07', 'App06', 'App05', 'App04', 'App03'], 'Recently added');
        eq(row(html, 'recent-updated'), ['Changed', 'Other', 'App02', 'App01'], 'Recently updated');
        if (!(html.indexOf('data-row="recent-added"') < html.indexOf('data-row="recent-updated"') && html.indexOf('data-row="recent-updated"') < html.indexOf('data-row="media"'))) fail('the rows are not in order');
        done();
    });
});

test('no dates: no Recently added, and Recently updated from the bundle numbers', function (done) {
    open(catalog([file('One', 995), file('Two', 1013), file('Three', 1014), file('Four', 995), file('Five', 1013)]), null, function (html) {
        eq(row(html, 'recent-added'), null, 'Recently added without dates');
        eq(row(html, 'recent-updated'), ['Three', 'Five', 'Two'], 'Recently updated');
        if (html.indexOf('b-new') >= 0) fail('a New badge without a date');
        done();
    });
});

test('every file from one bundle: no Recently updated', function (done) {
    open(catalog([file('One', 995), file('Two', 995)]), null, function (html) {
        eq(row(html, 'recent-updated'), null, 'Recently updated');
        eq(row(html, 'media'), ['One', 'Two'], 'the category row');
        done();
    });
});

test('New counts from the day the catalog was signed, and not for an app on the TV', function (done) {
    var files = [file('Fresh', 1014, '2026-12-07'), file('Have', 1014, '2026-12-07'), file('Edge', 1010, '2026-11-25'), file('Past', 1010, '2026-11-24')];
    // Signed on 8 December at 17:00: 25 November is 13 days and 17 hours back, 24 November is over 14.
    open(catalog(files), { A2STVStore: '0.0.0', Have000000: '1.0.0' }, function (html) {
        if (cardOf(html, 'recent-added', 'Fresh').indexOf('b-new') < 0 || cardOf(html, 'recent-added', 'Edge').indexOf('b-new') < 0) fail('an app of the last 14 days is not new');
        if (cardOf(html, 'recent-added', 'Past').indexOf('b-new') >= 0) fail('an app of 15 days ago is new');
        if (cardOf(html, 'recent-added', 'Have').indexOf('b-new') >= 0 || cardOf(html, 'recent-added', 'Have').indexOf('Installed') < 0) fail('an app on the TV says New instead of Installed');
        // The same catalog signed a year later: nothing is new, whatever the TV's clock says.
        open(catalog(files, '2027-12-08T17:00:00Z'), null, function (later) {
            if (later.indexOf('b-new') >= 0) fail('New did not go by the catalog\'s date');
            eq(row(later, 'recent-added'), ['Fresh', 'Have', 'Edge', 'Past'], 'the row a year later');
            done();
        });
    });
});

var WD = setTimeout(function () { fail('watchdog (20 s)'); }, 20000);
(function next(i) {
    if (i === tests.length) { clearTimeout(WD); console.log('recent.test.js: ' + tests.length + ' tests passed'); return; }
    tests[i][1](function () { next(i + 1); });
})(0);
