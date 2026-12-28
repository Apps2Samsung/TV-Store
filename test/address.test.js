/* The address a phone is given, against the real service: /ping never carries a "null" address, the
 * screen's hint is taken only for an address this machine has, and the log names the choice. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), cp = require('child_process');
var ownaddr = require('../tizen-app/service/ownaddr.js');
function fail(m) { if (child) child.kill(); console.error('FAIL: ' + m); process.exit(1); }
var dir = path.join(os.tmpdir(), 'a2s-addr-' + process.pid + '-' + Date.now()); fs.mkdirSync(dir);
var child = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], { env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH }, stdio: 'ignore' });
var WD = setTimeout(function () { fail('watchdog (20 s)'); }, 20000);
function call(method, p, data, cb) {
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, headers: data ? { 'Content-Length': Buffer.byteLength(data), 'Content-Type': 'application/json' } : {} }, function (res) {
        var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j, b); });
    });
    req.on('error', function (e) { cb(e); });
    if (data) req.write(data);
    req.end();
}
var tries = 0;
(function up() {
    call('GET', '/ping', null, function (e, code, j) {
        if (e || code !== 200) { if (++tries > 100) fail('the service never answered'); return setTimeout(up, 100); }
        var all = ownaddr.candidates(os.networkInterfaces());
        if (!Array.isArray(j.otherIps)) fail('/ping should list the other addresses: ' + JSON.stringify(j.otherIps));
        if (all.length ? (all.indexOf(j.ownIp) < 0 || j.logUrl !== 'http://' + j.ownIp + ':8077/log.txt') : (j.ownIp !== null || j.logUrl !== null)) fail('/ping address: ' + j.ownIp + ' ' + j.logUrl);
        if (String(j.logUrl).indexOf('null') >= 0 && all.length) fail('a "null" address: ' + j.logUrl);
        if (j.otherIps.length !== Math.max(0, all.length - 1)) fail('the others: ' + JSON.stringify([j.otherIps, all]));
        // An address this machine does not have is no hint; one it has is taken.
        call('POST', '/address', JSON.stringify({ ip: '203.0.113.9' }), function (e, code, a) {
            if (e || code !== 200 || !a.ok || a.ownIp !== j.ownIp || a.why === 'screen') fail('a foreign hint: ' + JSON.stringify(a));
            var want = all.length ? all[all.length - 1] : null;
            if (!want) return done();
            call('POST', '/address', JSON.stringify({ ip: want }), function (e, code, a) {
                if (e || !a.ok || (!/^169\.254\./.test(want) && all.length > 1 && (a.ownIp !== want || a.why !== 'screen'))) fail('the screen\'s hint: ' + JSON.stringify([a, want]));
                call('POST', '/address', '{}', function (e, code) {
                    if (code !== 400) fail('a hint without an address: ' + code);
                    call('GET', '/log.txt', null, function (e, code, x, text) {
                        if (text.indexOf('address: ') < 0) fail('the log should name the address chosen:\n' + text);
                        done();
                    });
                });
            });
        });
    });
})();
function done() { clearTimeout(WD); child.kill(); console.log('PASS: /ping carries a real address or none, the screen\'s hint counts only for an address of this TV, the log names the choice'); }
