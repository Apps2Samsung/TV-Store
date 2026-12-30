/* The 9013 WAS channel (#195) against a fake daemon: installApp builds the documented request (module,
 * func, appType, packetPath, installPath) and sends the borrowed caller id; the package is staged to a
 * readable tmp file and removed after; a refusal and an outright success are read from the answer; an
 * answer nobody can read is held against the daemon's app list (the app arriving there is an install,
 * never arriving is not, and with nothing to hold it against the daemon is taken at its word, unchecked);
 * getAppList asks under the rcr-device id. Nothing here touches a real TV. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http');

function fail(m) { try { srv.close(); } catch (e) {} console.error('FAIL: ' + m); process.exit(1); }

var TMP = path.join(os.tmpdir(), 'a2s-was9013-' + process.pid + '-' + Date.now());
fs.mkdirSync(TMP);
var PORT = 29013;
// The daemon's next answer to installApp: { status, body }; apps is its app list (null: the list does
// not answer), and arrive adds the installed app to it, as a real install would.
var reply = { status: 200, body: 'install completed' }, apps = [], arrive = false;
var byType = null;   // when set: the app list per type bit, { '2': [{ id, type }] }
var seen = [];   // { url, id, query, pkt }: what the fake daemon received
var srv = http.createServer(function (req, res) {
    var u = require('url').parse(req.url, true), q = u.query;
    var rec = { url: req.url, id: req.headers.id, query: q };
    seen.push(rec);
    if (q.func === 'getAppList') {
        if (apps === null) { res.statusCode = 500; return res.end(''); }
        if (byType) return res.end(JSON.stringify({ apps: (byType[q.type] || []).map(function (a) { return { app_id: a.id, app_type: a.type }; }) }));
        return res.end(JSON.stringify({ apps: apps.map(function (a) { return { appId: a }; }) }));
    }
    // Prove the package was staged somewhere the daemon could read it.
    if (q.packetPath) { try { rec.pkt = fs.readFileSync(q.packetPath, 'utf8'); } catch (e) { rec.pkt = null; } }
    if (arrive && apps) apps.push(q.appId);
    res.statusCode = reply.status;
    res.end(reply.body);
});
function installs() { return seen.filter(function (r) { return r.query.func === 'installApp'; }); }

process.env.A2S_WAS9013_PORT = String(PORT);
process.env.A2S_WAS9013_TMP = TMP;
process.env.A2S_WAS9013_CONFIRM_MS = '500';
process.env.A2S_WAS9013_CONFIRM_EVERY_MS = '50';
var was = require('../tizen-app/service/was9013.js');

var pkgFile = path.join(TMP, 'probe.signed.wgt');
fs.writeFileSync(pkgFile, 'SIGNED-PACKAGE-BYTES');

srv.listen(PORT, '127.0.0.1', function () { run(); });

function staged() { return fs.readdirSync(TMP).filter(function (n) { return n.indexOf('a2s-') === 0; }); }

function run() {
    // 1. interpret(): the answers that can be read, and 'unknown' for the rest.
    if (was.interpret(200, 'install completed') !== 'ok') fail('interpret install completed');
    if (was.interpret(200, 'appInstall return : [0]') !== 'ok') fail('interpret appInstall return [0]');
    if (was.interpret(200, '{"result":"true"}') !== 'unknown') fail('interpret an answer nobody knows');
    if (was.interpret(200, '{"errorcode":"0"}') !== 'unknown') fail('interpret errorcode 0 is no refusal');
    if (was.interpret(200, '{"errorcode":"102"}') !== 'refused') fail('interpret errorcode 102 is refused');
    if (was.interpret(200, '{"error_code": -3}') !== 'refused') fail('interpret error_code -3 is refused');
    if (was.interpret(200, '   ') !== 'unusable') fail('interpret blank 200 is unusable');
    if (was.interpret(500, 'oops') !== 'unusable') fail('interpret 500 is unusable');
    if (was.interpret(200, 'install failed[118, -12], reason: x') !== 'refused') fail('interpret install failed is refused');

    // 2. installApp: the request shape, the caller id, the staged file, an outright success.
    reply = { status: 200, body: 'install completed' }; apps = []; arrive = false; seen = [];
    was.installApp('oDDocratUh.Instagram', pkgFile, '/opt/media/USBDriveA1', function (err, verdict, body, confirmed) {
        if (err) fail('installApp error: ' + err.message);
        if (verdict !== 'ok' || confirmed !== true) fail('installApp verdict: ' + verdict + ' ' + confirmed);
        if (installs().length !== 1) fail('one installApp expected: ' + installs().length);
        var r = installs()[0];
        if (r.query.module !== 'Was') fail('module: ' + r.url);
        if (r.url.charAt(0) !== '/') fail('the request path must start with a slash: ' + r.url);
        if (r.query.appId !== 'oDDocratUh.Instagram') fail('appId: ' + r.url);
        if (r.query.appType !== '0') fail('appType must be 0: ' + r.url);
        if (r.query.installPath !== '/opt/media/USBDriveA1') fail('installPath: ' + r.url);
        if (r.id !== 'com.samsung.tv.store') fail('caller id: ' + r.id);
        if (r.pkt !== 'SIGNED-PACKAGE-BYTES') fail('the daemon could not read the staged package: ' + r.pkt);
        if (r.query.packetPath.indexOf(TMP) !== 0) fail('packetPath not under the tmp folder: ' + r.query.packetPath);
        if (staged().length) fail('the staged copy was not removed: ' + staged().join(','));

        // 3. A refusal from the daemon.
        reply = { status: 200, body: 'install failed[118, -12], reason: no' };
        was.installApp('x.App', pkgFile, '/opt/media/USBDriveA1', function (err, verdict) {
            if (err || verdict !== 'refused') fail('refused verdict: ' + (err ? err.message : verdict));

            // 4. An answer nobody can read, and the app arrives in the list: installed, and checked.
            reply = { status: 200, body: '{"result":"accepted"}' }; apps = ['other.App']; arrive = true;
            was.installApp('new.App', pkgFile, '/opt/media/USBDriveA1', function (err, verdict, body, confirmed) {
                if (err || verdict !== 'ok' || confirmed !== true) fail('arrives: ' + (err ? err.message : verdict + ' ' + confirmed));

                // 5. The same answer, and the app never arrives: not installed, so the caller falls back.
                apps = ['other.App']; arrive = false;
                was.installApp('lost.App', pkgFile, '/opt/media/USBDriveA1', function (err, verdict, body, confirmed) {
                    if (err || verdict !== 'unusable' || confirmed !== false) fail('never arrives: ' + (err ? err.message : verdict + ' ' + confirmed));
                    if (staged().length) fail('the staged copy stayed after the wait: ' + staged().join(','));

                    // 6. The app was there already (an update): nothing to hold the answer against.
                    apps = ['had.App'];
                    was.installApp('had.App', pkgFile, '/opt/media/USBDriveA1', function (err, verdict, body, confirmed) {
                        if (err || verdict !== 'ok' || confirmed !== false) fail('update: ' + (err ? err.message : verdict + ' ' + confirmed));
                        // Unchecked, so the daemon may still be reading it: the staged copy is kept for now.
                        if (staged().length !== 1) fail('the staged copy should stay while an unchecked install may still run: ' + staged().length);

                        // 7. The list does not answer: the daemon is taken at its word, unchecked.
                        apps = null;
                        was.installApp('blind.App', pkgFile, '/opt/media/USBDriveA1', function (err, verdict, body, confirmed) {
                            if (err || verdict !== 'ok' || confirmed !== false) fail('no list: ' + (err ? err.message : verdict + ' ' + confirmed));

                            // 8. getAppList under rcr-device.
                            apps = []; seen = [];
                            was.getAppList(function (err, status) {
                                if (err || status !== 200) fail('getAppList: ' + (err ? err.message : status));
                                if (seen[0].id !== 'rcr-device' || seen[0].query.func !== 'getAppList') fail('getAppList request: ' + seen[0].id + ' ' + seen[0].url);
                                // 9. The list by type bit: sixteen reads, one line each, nothing installed.
                                byType = { '2': [{ id: 'Web0000001.App', type: 2 }, { id: 'Web0000002.App', type: 2 }], '4': [{ id: 'org.native.app', type: 4 }] }; seen = [];
                                return was.sweep(function (lines) {
                                    if (lines.length !== 16 || seen.length !== 16 || installs().length !== 0) fail('sweep: sixteen list reads and no install: ' + lines.length + ' ' + seen.length);
                                    if (seen.map(function (r) { return r.query.type; }).join(',') !== '1,2,4,8,16,32,64,128,256,512,1024,2048,4096,8192,16384,32768') fail('sweep: one bit at a time: ' + seen.map(function (r) { return r.query.type; }).join(','));
                                    if (lines[1].indexOf('type 2: status 200') !== 0 || lines[1].indexOf('2 apps (Web0000001.App, Web0000002.App)') < 0 || lines[1].indexOf('app types in it: 2 x2') < 0) fail('sweep: the web bit: ' + lines[1]);
                                    if (lines[2].indexOf('1 apps (org.native.app)') < 0 || lines[2].indexOf('4 x1') < 0) fail('sweep: the native bit: ' + lines[2]);
                                    if (lines[0].indexOf('0 apps') < 0 || lines[0].indexOf('says: {"apps":[]}') < 0) fail('sweep: an empty bit says what came back: ' + lines[0]);
                                    srv.close();
                                    console.log('PASS: the request, the caller id, staging, the readable answers, an unknown answer held against the app list, and the list by type bit');
                                });
                                srv.close();
    var pl = was9013.places('{ "id" : null, "req" : "getAppList", "rsp" : { "applist" : [ { "app_id" : "A.one", "app_title" : "One", "app_installed_path" : "/opt/media/USBDriveA1/apps/A/" }, { "app_id" : "B.two", "app_installed_path" : "/opt/usr/home/owner/apps_rw/B/" }, { "app_title" : "no id" } ] } }');
    if (pl.length !== 2 || pl[0].id !== 'A.one' || pl[0].title !== 'One' || pl[0].path !== '/opt/media/USBDriveA1/apps/A/' || pl[1].path !== '/opt/usr/home/owner/apps_rw/B/') { console.error('FAIL: places: ' + JSON.stringify(pl)); process.exit(1); }
    // How long an install gets to show up: 90 s for a small package, 6 s more per megabyte, 10 minutes at most.
    var keepEnv = process.env.A2S_WAS9013_CONFIRM_MS; delete process.env.A2S_WAS9013_CONFIRM_MS;
    var w = [was9013.waitFor(0), was9013.waitFor(1348385), was9013.waitFor(14582926), was9013.waitFor(93498749), was9013.waitFor(500 * 1048576), was9013.waitFor(undefined)];
    if (JSON.stringify(w) !== JSON.stringify([90000, 102000, 174000, 600000, 600000, 90000])) { console.error('FAIL: waitFor: ' + JSON.stringify(w)); process.exit(1); }
    if (keepEnv !== undefined) process.env.A2S_WAS9013_CONFIRM_MS = keepEnv;
    if (was9013.places('{ "rsp" : -1 }').length || was9013.places('not json').length || was9013.places('').length) { console.error('FAIL: places of an unreadable list should be empty'); process.exit(1); }
                                console.log('PASS: the request, the caller id, staging, the readable answers, and an unknown answer held against the app list');
                            });
                        });
                    });
                });
            });
        });
    });
}
