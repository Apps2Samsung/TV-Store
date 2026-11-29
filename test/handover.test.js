/* Two TV-Store services on one TV (#41): the one that started last gets port 8077. A page talks to
 * whichever service has the port, with the token of the one that started last (the token file),
 * so with an older service on the port every call that needs the token was refused until the TV
 * restarted. The second service asks the first to let go, with its own token as the proof that it
 * is the one that started last; anything else that asks is turned away.
 * ES5, runs on Node 4.4.3 too. */
'use strict';
var cp = require('child_process'), fs = require('fs'), http = require('http'), os = require('os'), path = require('path');

function fail(m) { console.error('FAIL: ' + m); stop(); process.exit(1); }
var dir = path.join(os.tmpdir(), 'a2s-handover-' + process.pid + '-' + Date.now()); fs.mkdirSync(dir);
var children = [], WD = setTimeout(function () { fail('watchdog (40 s)'); }, 40000);
function stop() { clearTimeout(WD); children.forEach(function (c) { try { c.kill(); } catch (e) {} }); }
function spawn() {
    var c = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], { env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH, A2S_SDB_PORT: '1', A2S_AUTO_WAIT: '600000' }, stdio: 'ignore' });
    children.push(c);
    return c;
}
function call(method, p, data, cb) {
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, headers: data ? { 'Content-Length': Buffer.byteLength(data), 'Content-Type': 'application/json' } : {} }, function (res) {
        var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j); });
    });
    req.on('error', function (e) { cb(e); });
    req.end(data || undefined);
}
function token() { return fs.readFileSync(path.join(dir, '.a2s-upload-token'), 'utf8').trim(); }
function logs(cb) { call('GET', '/logs', null, function (e, code, j) { cb(e ? '' : (j && j.logs || []).join('\n')); }); }
function until(what, test, cb) {
    var n = 0;
    (function turn() { test(function (ok, detail) { if (ok) return cb(); if (++n > 150) fail(what + (detail ? ':\n' + detail : '')); setTimeout(turn, 100); }); })();
}

spawn();
until('the first service never answered', function (done) { call('GET', '/ping', null, function (e, code) { done(!e && code === 200); }); }, function () {
    var first = token();
    // Something that is not the service that started last: turned away, and the first one stays.
    call('POST', '/handover', JSON.stringify({ token: 'not-a-token' }), function (e, code, j) {
        if (e || !j || j.ok !== false) fail('a stranger was handed the port: ' + JSON.stringify(j));
        call('POST', '/handover', JSON.stringify({ token: first }), function (e, code, j) {
            if (e || !j || j.ok !== false) fail('the service handed the port to its own token: ' + JSON.stringify(j));
            spawn();
            // The second service writes its token, finds the port taken, asks, and has the port.
            until('the second service never took the port over', function (done) {
                logs(function (text) { done(text.indexOf('service: port 8077 is taken') >= 0 && text.indexOf('service: port 8077 came free after') >= 0, text); });
            }, function () {
                var second = token();
                if (second === first) fail('the second service did not write its own token');
                logs(function (text) {
                    if (text.indexOf('asked the service on port 8077 to let go: it lets go') < 0) fail('the log does not say that it asked:\n' + text);
                    // The service on the port is the one whose token the page reads.
                    call('POST', '/selfupdate/ack', JSON.stringify({ version: '0.0.0' }), function (e, code, j) {
                        if (e || !j || !j.ok) fail('the second service does not answer');
                        call('POST', '/handover', JSON.stringify({ token: first }), function (e, code, j) {
                            if (e || !j || j.ok !== false) fail('the service that started last gave the port back to an older one: ' + JSON.stringify(j));
                            stop();
                            try { fs.readdirSync(dir).forEach(function (f) { try { fs.unlinkSync(path.join(dir, f)); } catch (x) {} }); fs.rmdirSync(dir); } catch (x) {}
                            console.log('PASS: of two TV-Store services the one that started last gets the port; a stranger, its own token and an older service are turned away');
                            process.exit(0);
                        });
                    });
                });
            });
        });
    });
});
