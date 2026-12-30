/* What a head says is under a package id on this TV (Apps2Samsung#1301).
 * An app and its forks are built with one package id. An older Apps2Samsung put the original under
 * the id it had remembered for a fork's file, and that id reads as "the fork". Only the head has
 * the install written down, so it tells TV-Store.
 *   - the service: a head is a phone or PC, so POST /told is answered for another device than the
 *     TV (0.3.68 answered 403 "only this TV may use TV-Store"), but not for a page of another web
 *     site; it takes { apps: [{ packageId, catalogKey, version }] }, keeps it over a
 *     restart of the list, takes it back when no file is named, refuses junk, and logs it;
 *   - the page (the real script, see page-harness.js): without the word the TV's copy is the fork
 *     and its update is offered; with it the copy is the original and nothing is offered; the word
 *     counts only while the TV has the version the head saw. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), cp = require('child_process');
var harness = require('./page-harness.js'), page = harness.page;
var child = null, PC = '127.0.0.2';   // the service is told to see this address as another device
function fail(m) { if (child) child.kill(); console.error('FAIL: ' + m); process.exit(1); }
var WD = setTimeout(function () { fail('watchdog (40 s)'); }, 40000);

var dir = path.join(os.tmpdir(), 'a2s-told-' + process.pid + '-' + Date.now()); fs.mkdirSync(dir);
child = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], { env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH, A2S_NOT_OWN: PC }, stdio: 'ignore' });
function call(method, p, data, cb, origin) {
    var headers = data ? { 'Content-Length': Buffer.byteLength(data), 'Content-Type': 'application/json' } : {};
    if (origin) headers.Origin = origin;
    // /told is said by the PC; the rest is asked on the TV itself.
    var o = { host: '127.0.0.1', port: 8077, path: p, method: method, headers: headers };
    if (p === '/told' || p === '/pkgids?pc') o.localAddress = PC;
    var req = http.request(o, function (res) {
        var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j, b); });
    });
    req.on('error', function (e) { cb(e); });
    if (data) req.write(data);
    req.end();
}
var KEY = 'reisxd/TizenTube/TizenTubeCobalt.wgt';
var tries = 0;
(function up() {
    call('GET', '/ping', null, function (e, code) {
        if (e || code !== 200) { if (++tries > 100) fail('the service never answered'); return setTimeout(up, 100); }
        call('GET', '/pkgids?pc', null, function (e, code) {
          if (e) fail('this test needs to reach the service from ' + PC + ': ' + e.message);
          if (code !== 403) fail('the PC stands in for another device, so the rest of the service refuses it: ' + code);
          call('POST', '/told', JSON.stringify({ apps: [{ packageId: 'QPFjkXv25Y', catalogKey: KEY, version: '2.1.1' }] }), function (e, code, j) {
           if (code !== 403 || !j || j.ok !== false) fail('a page of another web site must not say it: ' + code + ' ' + JSON.stringify(j));
        call('POST', '/told', '{}', function (e, code, j) {
            if (e) fail('the PC could not reach /told: ' + e.message);
            if (code !== 400 || j.ok !== false) fail('a body without apps: ' + code + ' ' + JSON.stringify(j));
            var said = { apps: [{ packageId: 'QPFjkXv25Y', catalogKey: KEY, version: '2.1.1' }, { packageId: 'not an id', catalogKey: KEY, version: '1' }, { packageId: 'NoVersion1', catalogKey: KEY }] };
            call('POST', '/told', JSON.stringify(said), function (e, code, j) {
                if (code !== 200 || !j.ok || j.changed !== 1 || j.count !== 1) fail('one app told, junk left out: ' + code + ' ' + JSON.stringify(j));
                call('POST', '/told', JSON.stringify(said), function (e, code, j) {
                    if (!j.ok || j.changed !== 0 || j.count !== 1) fail('the same word again changes nothing: ' + JSON.stringify(j));
                    call('GET', '/log.txt', null, function (e, code, x, text) {
                        if (text.indexOf('says QPFjkXv25Y on this TV is ' + KEY + ' v2.1.1') < 0) fail('the log should say what was told:\n' + text);
                        if (text.split('says QPFjkXv25Y').length !== 2) fail('told once, logged once:\n' + text);
                        call('POST', '/told', JSON.stringify({ apps: [{ packageId: 'QPFjkXv25Y', catalogKey: null }] }), function (e, code, j) {
                            if (!j.ok || j.changed !== 1 || j.count !== 0) fail('taken back: ' + JSON.stringify(j));
                            call('GET', '/pkgids', null, function (e, code, j) {
                                if (code !== 200 || !j.told || Object.keys(j.told).length) fail('the screen reads what is told: ' + code + ' ' + JSON.stringify(j && j.told));
                                child.kill(); child = null;
                                pages();
                            });
                        });
                    });
                });
            });
        });
          }, 'https://evil.example');
        });
    });
})();

// The page. The original's two files and the fork's two, all one package; the TV has it under the
// id derived for the fork's old-Tizen file.
var PKG = 'TubePkg001', FORK_ID = 'ForkDerivd', ORIG_ID = 'OrigDerivd';
function hex(c) { return new Array(65).join(c); }
function asset(name, pkg, version) { return { name: name, browser_download_url: 'https://dl.test/' + pkg + '/' + version + '/' + name, digest: 'sha256:' + hex('a'), package_id: pkg, app_id: pkg + '.App', package_version: version }; }
function entry(name, variant, file, version, repo) { return { name: name, group: 'TizenTube', variant: variant, file: file, version: version, package_id: PKG, app_id: PKG + '.App', repo: repo, category: 'streaming' }; }
// one: the original ships a single file, so the screen knows which one the TV has and Update all takes it.
function catalog(original, one) {
    original = original || '2.1.1';
    return { schemaVersion: 1, providers: [
        { id: 'tizentube', ok: true, url: 'https://api.github.com/repos/reisxd/TizenTube/releases', releases: [{ assets: one ? [asset('TizenTubeCobalt.wgt', PKG, original)] : [asset('TizenTubeCobalt.wgt', PKG, original), asset('TizenTubeOld.wgt', PKG, original)] }] },
        { id: 'tizen-community', ok: true, url: 'https://api.github.com/repos/x/community/releases',
          releases: [{ assets: [asset('ForkCobalt.wgt', PKG, '2.4.1'), asset('ForkOld.wgt', PKG, '2.4.1')] }],
          catalog: { apps: [entry('tube', 'jay · Tizen 6+', 'ForkCobalt.wgt', '2.4.1', 'jay/TizenTube'), entry('tube', 'jay · Tizen 3 to 5.5', 'ForkOld.wgt', '2.4.1', 'jay/TizenTube')] } }] };
}
function rows(html) {
    var out = [], re = /data-k="tv:([^"]+)"[^>]*>(.*?)<div class="mt">([^<]*)</g, m;
    while ((m = re.exec(html))) if (/tube/i.test(m[1])) out.push({ key: m[1], line: m[3] });
    return out;
}
var IDS = {};
IDS['https://dl.test/' + PKG + '/2.1.1/TizenTubeCobalt.wgt'] = ORIG_ID;
IDS['https://dl.test/' + PKG + '/2.4.1/ForkOld.wgt'] = FORK_ID;
function tvPage(told, version, cb) {
    var inst = { A2STVStore: '0.0.0' }; inst[FORK_ID] = version;
    var p = page({ catalog: catalog(), installed: inst, answer: function (m, path) { return path === '/pkgids' ? { ok: true, ids: IDS, removed: {}, told: told } : null; } });
    p.settle(function () { p.press('tabTv'); p.settle(function () { cb(rows(p.html('page'))); }); });
}
function pages() {
    var word = {}; word[FORK_ID] = { id: ORIG_ID, version: '2.1.1' };
    tvPage(undefined, '2.1.1', function (r) {
        if (r.length !== 1 || r[0].key !== 'c:TizenTube' || r[0].line.indexOf('v2.4.1 in the catalog') < 0) fail('without the word the copy reads as the fork, with its update: ' + JSON.stringify(r));
        tvPage(word, '2.1.1', function (r) {
            if (r.length !== 1 || r[0].key !== 'p:tizentube' || r[0].line.indexOf('v2.1.1') !== 0 || r[0].line.indexOf('in the catalog') >= 0) fail('with the word the copy is the original, nothing offered: ' + JSON.stringify(r));
            tvPage(word, '2.4.1', function (r) {
                if (r.length !== 1 || r[0].key !== 'c:TizenTube') fail('another version on the TV than the head saw: the word no longer counts: ' + JSON.stringify(r));
                return update();
            });
        });
    });
}
// The original's next release, updated from this screen: the install is asked for the copy that is
// there (the fork's id), with the id derived for the original's file and the version, so the
// service lands it on that copy and moves the head's word on. Not a second app under the own id.
function update() {
    var ids = {}; ids['https://dl.test/' + PKG + '/2.1.2/TizenTubeCobalt.wgt'] = ORIG_ID; ids['https://dl.test/' + PKG + '/2.4.1/ForkOld.wgt'] = FORK_ID;
    var word = {}; word[FORK_ID] = { id: ORIG_ID, version: '2.1.1' };
    var inst = { A2STVStore: '0.0.0' }; inst[FORK_ID] = '2.1.1';
    var p = page({ catalog: catalog('2.1.2', true), installed: inst, answer: function (m, path) { return path === '/pkgids' ? { ok: true, ids: ids, removed: {}, told: word } : null; } });
    p.settle(function () {
        p.press('tabTv');
        p.settle(function () {
            var r = rows(p.html('page'));
            if (r.length !== 1 || r[0].key !== 'p:tizentube' || r[0].line.indexOf('v2.1.2 in the catalog') < 0) fail('the original\'s own update is offered: ' + JSON.stringify(r));
            p.press('', { 'data-act': 'updall' });
            p.settle(function () {
                var i = p.installs[0];
                if (p.installs.length !== 1 || !i || i.packageId !== FORK_ID || i.derivedId !== ORIG_ID || i.version !== '2.1.2' || i.file !== 'TizenTubeCobalt.wgt') fail('the update is asked for the copy that is there: ' + JSON.stringify(p.installs));
                clearTimeout(WD);
                console.log('PASS: a phone or PC may say it and another web site may not; a head\'s word on what is under a package id is kept, logged and taken back; the page reads the original under a fork\'s id from it, while the TV has that version');
                process.exit(0);
            });
        });
    });
}
