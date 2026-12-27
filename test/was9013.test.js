/* The 9013 WAS channel (#195) against a fake daemon: installApp builds the documented request (module,
 * func, appType, packetPath, installPath) and sends the borrowed caller id; the package is staged to a
 * readable tmp file and removed after; the reply is read as ok, refused or unusable; getAppList asks
 * under the rcr-device id. Nothing here touches a real TV. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http');

function fail(m) { try { srv.close(); } catch (e) {} console.error('FAIL: ' + m); process.exit(1); }

var TMP = path.join(os.tmpdir(), 'a2s-was9013-' + process.pid + '-' + Date.now());
fs.mkdirSync(TMP);
var PORT = 29013;
// The daemon's next reply: { status, body }. The test sets it before each call.
var reply = { status: 200, body: 'install completed' };
var seen = [];   // { url, id, pkt }: what the fake daemon received
var srv = http.createServer(function (req, res) {
    var u = require('url').parse(req.url, true), q = u.query;
    var rec = { url: req.url, id: req.headers.id, query: q };
    // Prove the package was staged somewhere the daemon could read it.
    if (q.packetPath) { try { rec.pkt = fs.readFileSync(q.packetPath, 'utf8'); } catch (e) { rec.pkt = null; } }
    seen.push(rec);
    res.statusCode = reply.status;
    res.end(reply.body);
});

process.env.A2S_WAS9013_PORT = String(PORT);
process.env.A2S_WAS9013_TMP = TMP;
var was = require('../tizen-app/service/was9013.js');

var pkgFile = path.join(TMP, 'probe.signed.wgt');
fs.writeFileSync(pkgFile, 'SIGNED-PACKAGE-BYTES');

srv.listen(PORT, '127.0.0.1', function () { run(); });

function run() {
    // 1. interpret(), read like wascmd's words.
    if (was.interpret(200, 'install completed') !== 'ok') fail('interpret install completed');
    if (was.interpret(200, 'appInstall return : [0]') !== 'ok') fail('interpret appInstall return [0]');
    if (was.interpret(200, '{"result":"true"}') !== 'ok') fail('interpret result true');
    if (was.interpret(200, 'anything the daemon prints') !== 'ok') fail('interpret 200 non-empty is ok');
    if (was.interpret(200, '   ') !== 'unusable') fail('interpret blank 200 is unusable');
    if (was.interpret(500, 'oops') !== 'unusable') fail('interpret 500 is unusable');
    if (was.interpret(200, 'install failed[118, -12], reason: x') !== 'refused') fail('interpret install failed is refused');
    if (was.interpret(200, '{"errorcode":"102"}') !== 'refused') fail('interpret errorcode is refused');

    // 2. installApp: the request shape, the caller id, the staged file, the verdict.
    reply = { status: 200, body: 'install completed' };
    seen = [];
    was.installApp('oDDocratUh.Instagram', pkgFile, '/opt/media/USBDriveA1', function (err, verdict, body) {
        if (err) fail('installApp error: ' + err.message);
        if (verdict !== 'ok') fail('installApp verdict: ' + verdict);
        if (seen.length !== 1) fail('one request expected: ' + seen.length);
        var r = seen[0];
        if (r.query.module !== 'Was' || r.query.func !== 'installApp') fail('module/func: ' + r.url);
        if (r.query.appId !== 'oDDocratUh.Instagram') fail('appId: ' + r.url);
        if (r.query.appType !== '0') fail('appType must be 0: ' + r.url);
        if (r.query.installPath !== '/opt/media/USBDriveA1') fail('installPath: ' + r.url);
        if (r.id !== 'com.samsung.tv.store') fail('caller id: ' + r.id);
        if (r.pkt !== 'SIGNED-PACKAGE-BYTES') fail('the daemon could not read the staged package: ' + r.pkt);
        if (!/^\/tmp|a2s-/.test(r.query.packetPath) && r.query.packetPath.indexOf(TMP) !== 0) fail('packetPath not under tmp: ' + r.query.packetPath);
        // The staged copy is gone again.
        var left = fs.readdirSync(TMP).filter(function (n) { return n.indexOf('a2s-') === 0; });
        if (left.length) fail('the staged copy was not removed: ' + left.join(','));

        // 3. A refusal from the daemon.
        reply = { status: 200, body: 'install failed[118, -12], reason: no' };
        was.installApp('x.App', pkgFile, '/opt/media/USBDriveA1', function (err, verdict) {
            if (err) fail('refused call error: ' + err.message);
            if (verdict !== 'refused') fail('refused verdict: ' + verdict);

            // 4. getAppList under rcr-device.
            reply = { status: 200, body: '[]' };
            seen = [];
            was.getAppList(function (err, status, body) {
                if (err) fail('getAppList error: ' + err.message);
                if (status !== 200) fail('getAppList status: ' + status);
                if (seen[0].id !== 'rcr-device') fail('getAppList caller id: ' + seen[0].id);
                if (seen[0].query.func !== 'getAppList') fail('getAppList func: ' + seen[0].url);
                srv.close();
                console.log('was9013.test.js passed');
            });
        });
    });
}
