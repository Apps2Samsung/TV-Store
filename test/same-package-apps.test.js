/* Two catalog apps with one name and one package id (Apps2Samsung#1252), against the real page
 * script (see page-harness.js). TizenTube itself and the community group "TizenTube" of its forks
 * both ship TizenTubeCobalt.wgt as one package; the group also folds a build from another
 * repository with its own package and its own icon.
 *   - a TV on the original's version is the original, and no row for the group shows;
 *   - a TV on a version only the fork can be (newer than everything the original offers) is the
 *     fork: it gets the fork's update, the row says whose build that is and shows the fork's icon,
 *     not the icon of the other repository that the group card has;
 *   - a TV behind both is the original, the app the catalog lists first;
 *   - the app TV-Store itself installed is the one it wrote down, whatever the versions say,
 *     until the TV has a version that app never had, or one only the other app offers (the fork
 *     taken from here, then the original put back from a PC): that record is dropped;
 *   - an install from here writes that down, and the record goes into a backup;
 *   - a copy TV-Store installed before it kept that record is written down while the version on
 *     the TV still matches one of the two apps only;
 *   - with verbose logging on, the claim and its reason go to the TV-Store log, once. */
'use strict';
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;
var backup = require('../tizen-app/service/backup.js');

var PKG = 'TubePkg001';
function hex(c) { return new Array(65).join(c); }
function asset(name, pkg, version, icon) {
    var a = { name: name, browser_download_url: 'https://dl.test/' + pkg + '/' + version + '/' + name, digest: 'sha256:' + hex('a'), package_id: pkg, app_id: pkg + '.App', package_version: version };
    if (icon) { a.icon = 'https://dl.test/' + icon + '.png'; a.icon_digest = 'sha256:' + hex(icon); }
    return a;
}
function entry(name, variant, file, pkg, version, repo) { return { name: name, group: 'TizenTube', variant: variant, file: file, version: version, package_id: pkg, app_id: pkg + '.App', repo: repo, category: 'streaming' }; }
function catalog(fork) {
    return { schemaVersion: 1, providers: [
        { id: 'tizentube', ok: true, url: 'https://api.github.com/repos/reisxd/TizenTube/releases', releases: [{ assets: [asset('TizenTubeCobalt.wgt', PKG, '2.1.1', 'c'), asset('TizenTubeOld.wgt', PKG, '2.1.1', 'c')] }] },
        { id: 'tizen-community', ok: true, url: 'https://api.github.com/repos/x/community/releases',
          releases: [{ assets: [asset('TizenTube-old-tizen.wgt', 'OldPkg0001', '2.6.0', 'd'), asset('ForkCobalt.wgt', PKG, fork, 'f'), asset('ForkOld.wgt', PKG, fork, 'f')] }],
          catalog: { apps: [entry('TizenTube Old Tizen', 'eleven · Old Tizen', 'TizenTube-old-tizen.wgt', 'OldPkg0001', '2.6.0', 'eleven/TizenTube-old-tizen'),
                            entry('tube', 'jay · Tizen 6+', 'ForkCobalt.wgt', PKG, fork, 'jay/TizenTube'), entry('tube', 'jay · Tizen 3 to 5.5', 'ForkOld.wgt', PKG, fork, 'jay/TizenTube')] } }] };
}
// The fork's files carry the original's names in the real catalog; here too for the record tests.
function sameNames(cat) {
    var c = cat.providers[1];
    c.releases[0].assets[1].name = c.catalog.apps[1].file = 'TizenTubeCobalt.wgt';
    c.releases[0].assets[2].name = c.catalog.apps[2].file = 'TizenTubeOld.wgt';
    return cat;
}
// The TizenTube rows of On the TV: [{ key, icon, line }].
function rows(html) {
    var out = [], re = /data-k="tv:([^"]+)"[^>]*>(.*?)<div class="mt">([^<]*)</g, m;
    while ((m = re.exec(html))) if (/tube/i.test(m[1])) out.push({ key: m[1], icon: ((/\/icon\/([0-9a-f])/.exec(m[2])) || [])[1] || '', line: m[3] });
    return out;
}
function eq(a, b, what) { if (JSON.stringify(a) !== JSON.stringify(b)) fail(what + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); }

var CASES = [
    { what: 'a TV on the original\'s version', tv: '2.1.1', want: [{ key: 'p:tizentube', icon: 'c', line: 'v2.1.1 · variant not known' }] },
    { what: 'a TV on a version only the fork can be', tv: '2.3.0', want: [{ key: 'c:TizenTube', icon: 'f', line: 'v2.3.0 installed · v2.4.1 in the catalog (jay)' }] },
    { what: 'a TV on the fork\'s version', tv: '2.4.1', want: [{ key: 'c:TizenTube', icon: 'f', line: 'v2.4.1 · variant not known' }] },
    { what: 'a TV behind both', tv: '2.0.0', want: [{ key: 'p:tizentube', icon: 'c', line: 'v2.0.0 installed · v2.1.1 in the catalog' }] },
    { what: 'the file TV-Store installed tells the apps apart', tv: '2.0.0', storage: { 'a2s.tvstore.variants': { TubePkg001: 'ForkCobalt.wgt' } },
      want: [{ key: 'c:TizenTube', icon: 'f', line: 'v2.0.0 installed · v2.4.1 in the catalog (jay · Tizen 6+)' }] },
    { what: 'the app TV-Store installed, with the same file name in both', tv: '2.0.0', same: true, storage: { 'a2s.tvstore.variants': { TubePkg001: 'TizenTubeCobalt.wgt' }, 'a2s.tvstore.apps': { TubePkg001: 'c:TizenTube' } },
      want: [{ key: 'c:TizenTube', icon: 'f', line: 'v2.0.0 installed · v2.4.1 in the catalog (jay · Tizen 6+)' }] },
    { what: 'the same TV without that record', tv: '2.0.0', same: true, storage: { 'a2s.tvstore.variants': { TubePkg001: 'TizenTubeCobalt.wgt' } },
      want: [{ key: 'p:tizentube', icon: 'c', line: 'v2.0.0 installed · v2.1.1 in the catalog (TizenTubeCobalt)' }] },
    { what: 'a record the TV has outgrown', tv: '2.4.1', same: true, storage: { 'a2s.tvstore.variants': { TubePkg001: 'TizenTubeCobalt.wgt' }, 'a2s.tvstore.apps': { TubePkg001: 'p:tizentube' } },
      want: [{ key: 'c:TizenTube', icon: 'f', line: 'v2.4.1 · jay · Tizen 6+' }] },
    { what: 'the fork written down, the original put back from a PC', tv: '2.1.1', same: true, storage: { 'a2s.tvstore.variants': { TubePkg001: 'TizenTubeCobalt.wgt' }, 'a2s.tvstore.apps': { TubePkg001: 'c:TizenTube' } },
      want: [{ key: 'p:tizentube', icon: 'c', line: 'v2.1.1 · TizenTubeCobalt' }], apps: { TubePkg001: 'p:tizentube' } },
    { what: 'the same without a file written down', tv: '2.1.1', same: true, storage: { 'a2s.tvstore.apps': { TubePkg001: 'c:TizenTube' } },
      want: [{ key: 'p:tizentube', icon: 'c', line: 'v2.1.1 · variant not known' }], apps: {} }
];

var WD = setTimeout(function () { fail('watchdog (30 s)'); }, 30000);
(function next(i) {
    if (i >= CASES.length) return learn();
    var c = CASES[i], inst = { A2STVStore: '0.0.0' }; inst[PKG] = c.tv;
    var p = page({ catalog: c.same ? sameNames(catalog('2.4.1')) : catalog('2.4.1'), installed: inst, storage: c.storage || {} });
    p.settle(function () {
        p.press('tabTv');
        p.settle(function () { eq(rows(p.html('page')), c.want, c.what); if (c.apps) eq(p.stored('a2s.tvstore.apps') || {}, c.apps, c.what + ', the record'); next(i + 1); });
    });
})(0);

// Installed by a TV-Store from before the record: the fork's version is on the TV, so it is the fork,
// and that is written down. A copy that matches neither version is not.
function learn() {
    var p = page({ catalog: sameNames(catalog('2.4.1')), installed: { A2STVStore: '0.0.0', TubePkg001: '2.4.1' }, storage: { 'a2s.tvstore.variants': { TubePkg001: 'TizenTubeCobalt.wgt' } } });
    p.settle(function () {
        p.press('tabTv');
        p.settle(function () {
            eq(p.stored('a2s.tvstore.apps'), { TubePkg001: 'c:TizenTube' }, 'an older install, written down from its version');
            var q = page({ catalog: sameNames(catalog('2.4.1')), installed: { A2STVStore: '0.0.0', TubePkg001: '2.0.0' }, storage: { 'a2s.tvstore.variants': { TubePkg001: 'TizenTubeCobalt.wgt' } } });
            q.settle(function () {
                q.press('tabTv');
                q.settle(function () {
                    eq(q.stored('a2s.tvstore.apps'), null, 'a version that matches neither app writes nothing down');
                    install();
                });
            });
        });
    });
}
// An install of the fork from here is written down, and stays the fork when the original moves past it.
function install() {
    var p = page({ catalog: sameNames(catalog('2.4.1')), installed: { A2STVStore: '0.0.0' } });
    p.settle(function () {
        p.press('', { 'data-app': 'c:TizenTube', 'data-vi': '1' });
        p.settle(function () {
            p.press('', { 'data-act': 'install' });
            p.settle(function () {
                if (p.installs.length !== 1 || p.installs[0].file !== 'TizenTubeCobalt.wgt' || p.installs[0].url.indexOf('/2.4.1/') < 0) fail('the fork was not installed: ' + JSON.stringify(p.installs));
                eq(p.stored('a2s.tvstore.apps'), { TubePkg001: 'c:TizenTube' }, 'what the install wrote down');
                later(p.stored('a2s.tvstore.apps'));
            });
        });
    });
}
function later(apps) {
    // Now the original is at 2.5.0 and the fork at 2.6.0: both are ahead of the TV's 2.4.1.
    var cat = sameNames(catalog('2.6.0'));
    cat.providers[0].releases[0].assets.forEach(function (a) { a.package_version = '2.5.0'; });
    var p = page({ catalog: cat, installed: { A2STVStore: '0.0.0', TubePkg001: '2.4.1' }, storage: { 'a2s.tvstore.variants': { TubePkg001: 'TizenTubeCobalt.wgt' }, 'a2s.tvstore.apps': apps } });
    p.settle(function () {
        p.press('tabTv');
        p.settle(function () {
            eq(rows(p.html('page')), [{ key: 'c:TizenTube', icon: 'f', line: 'v2.4.1 installed · v2.6.0 in the catalog (jay · Tizen 6+)' }], 'the fork TV-Store installed, once the original passed it');
            // The record in a backup: kept, cut to what is a key, and only for packages on the TV.
            var part = backup.pagePart({ apps: { TubePkg001: 'c:TizenTube', GonePkg001: 'p:gone', Bad: 7 } });
            eq(part.apps, { TubePkg001: 'c:TizenTube', GonePkg001: 'p:gone' }, 'the record in a backup');
            eq(backup.forInstalled({ page: part, service: {} }, ['TubePkg001']).apps, { TubePkg001: 'c:TizenTube' }, 'the record after a restore');
            verbose();
        });
    });
}
// Verbose logging: which app got the package, and why, is handed to the service for its log.
function verbose() {
    var sent = [];
    var p = page({ catalog: sameNames(catalog('2.4.1')), installed: { A2STVStore: '0.0.0', TubePkg001: '2.0.0' },
        storage: { 'a2s.store.settings': { verboseLog: true }, 'a2s.tvstore.apps': { TubePkg001: 'c:TizenTube' } },
        answer: function (m, path, body) { if (path === '/log/page') { sent.push(body.lines); return { ok: true }; } return null; } });
    p.settle(function () {
        p.press('tabTv');
        p.settle(function () {
            var all = [].concat.apply([], sent);
            if (sent.length !== 1 || all.length !== 1) fail('one claim line, sent once, expected: ' + JSON.stringify(sent));
            ['claim: TubePkg001 v2.0.0 on the TV -> c:TizenTube (the app TV-Store wrote down)', 'p:tizentube TizenTubeCobalt.wgt v2.1.1 + TizenTubeOld.wgt v2.1.1',
             'c:TizenTube TizenTubeCobalt.wgt v2.4.1 + TizenTubeOld.wgt v2.4.1', 'app written down: c:TizenTube', 'file written down: none'].forEach(function (part) {
                if (all[0].indexOf(part) < 0) fail('the claim line lacks "' + part + '": ' + all[0]);
            });
            var q = page({ catalog: sameNames(catalog('2.4.1')), installed: { A2STVStore: '0.0.0', TubePkg001: '2.1.1' },
                answer: function (m, path) { if (path === '/log/page') fail('a claim was logged with verbose logging off'); return null; } });
            q.settle(function () { q.press('tabTv'); q.settle(function () {
            clearTimeout(WD);
            console.log('PASS');
            console.log('  two apps with one name and one package: the TV\'s version says which, the fork is not read as the original');
            console.log('  the row shows the icon of the build on the TV and says whose build an update is');
            console.log('  the app TV-Store installed is written down and kept in a backup');
            console.log('  verbose logging: the claim and its reason go to the log, once');
            process.exit(0);
            }); });
        });
    });
}
