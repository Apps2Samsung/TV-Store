/* The loopback probe asked again (0.3.53), against the real service as a child with sdbd pointed at
 * a fake. A TV that starts the service by itself (on-boot) had an sdbd that closed the one probe at
 * start, so the relay stayed off for the whole run although Host PC IP was 127.0.0.1.
 * 1. No sdbd at start, one that takes loopback a little later: the probe is repeated after its wait
 *    and the relay turns itself on, with nobody asking.
 * 2. An sdbd that turns loopback away until the waits are used up, then takes it: GET /relay from a
 *    phone makes the service ask sdbd again, and the relay turns itself on.
 * 3. The relay turned off in Settings is a choice: asking does not turn it on. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), cp = require('child_process');
var fake = require('./fake-sdbd.js');

var SDB = 26191, RELAY = 26192;
var child = null, err = '', handle = null;
var WD = setTimeout(function () { fail('watchdog (60 s)' + (err ? '\n' + err : '')); }, 60000);
function fail(m) { stop(); console.error('FAIL: ' + m); process.exit(1); }
function stop() { clearTimeout(WD); if (child) child.kill(); if (handle && handle.server) try { handle.server.close(); } catch (e) {} }
function newDir(tag) { var d = path.join(os.tmpdir(), 'a2s-relayretry-' + tag + '-' + process.pid + '-' + Date.now()); fs.mkdirSync(d); return d; }
function takesLoopback(cb) { fake.start(SDB, { shell: function (cmd) { return /getduid/.test(cmd) ? 'TESTDUID12345\n' : 'ok\n'; } }, function (h) { handle = h; cb(); }); }

function call(method, p, data, cb) {
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, headers: data ? { 'Content-Length': Buffer.byteLength(data), 'Content-Type': 'application/json' } : {} }, function (res) {
        var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j); });
    });
    req.on('error', function (e) { cb(e); });
    if (data) req.write(data);
    req.end();
}
function relayNow(cb) { call('GET', '/relay', null, function (e, code, j) { if (e || !j || !j.relay) fail('GET /relay: ' + (e ? e.message : code)); cb(j.relay); }); }
function logText(cb) { http.get({ host: '127.0.0.1', port: 8077, path: '/log.txt' }, function (res) { var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { cb(b); }); }).on('error', function (e) { fail('/log.txt: ' + e.message); }); }
// Start the service on dir with the waits of the probe set, and call back once it answers.
function startService(dir, retryMs, gapMs, cb) {
    err = '';
    child = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], { env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH, A2S_SDB_PORT: String(SDB), A2S_RELAY_PORT: String(RELAY), A2S_PROBE_RETRY: String(retryMs), A2S_PROBE_GAP: String(gapMs) }, stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', function (d) { err += d; });
    var tries = 0;
    (function waitUp() {
        call('GET', '/log.txt', null, function (e, code) {
            if (e || code !== 200) { if (++tries > 100 || child.exitCode !== null) fail('the service never answered' + (err ? '\n' + err : '')); return setTimeout(waitUp, 100); }
            cb();
        });
    })();
}
function stopService(cb) { var c = child; child = null; c.once('exit', function () { setTimeout(cb, 200); }); c.kill(); }

// 1. Nothing listens where sdbd should be: the probe at start (1 s) fails. sdbd comes up after it,
// and the next probe (2 s later; asking is shut off by a long gap) turns the relay on.
var dir1 = newDir('later');
startService(dir1, 2000, 600000, function () {
    setTimeout(function () {
        relayNow(function (r) {
            if (r.enabled || r.listening) fail('without sdbd the relay must be off: ' + JSON.stringify(r));
            logText(function (text) {
                if (!/relay: off: sdbd does not take a connection on 127\.0\.0\.1/.test(text) || !/asks again/.test(text)) fail('the log must say that the relay is off and that sdbd is asked again:\n' + text);
                takesLoopback(function () {
                    setTimeout(function () {
                        relayNow(function (r) {
                            if (!r.enabled || !r.listening || r.port !== RELAY || !/127\.0\.0\.1/.test(r.auto || '')) fail('the probe asked again must turn the relay on: ' + JSON.stringify(r));
                            if (fs.existsSync(path.join(dir1, '.a2s-relay.json'))) fail('turned on by itself must not be saved');
                            logText(function (text) {
                                if ((text.match(/relay: off: sdbd does not take/g) || []).length !== 1) fail('the off line must be logged once:\n' + text);
                                stopService(function () { handle.server.close(); whenAsked(); });
                            });
                        });
                    }, 2600);
                });
            });
        });
    }, 1500);
});
// 2. sdbd turns loopback away (as with Host PC IP elsewhere) while the five waits pass, 100 ms
// each. Then it takes loopback: nothing happens by itself, and a phone's GET /relay asks again.
function whenAsked() {
    fake.start(SDB, { hostPcIp: '10.99.99.99', shell: function () { return 'ok\n'; } }, function (h) {
        handle = h;
        var dir = newDir('asked');
        startService(dir, 100, 300, function () {
            setTimeout(function () {
                if (h.drops < 6) fail('the probe at start and its five repeats must have reached sdbd: ' + h.drops);
                var before = h.drops;
                setTimeout(function () {
                    if (h.drops !== before) fail('after its waits the probe must not go on by itself: ' + before + ' -> ' + h.drops);
                    h.server.close();
                    takesLoopback(function () {
                        relayNow(function (r) {
                            if (r.enabled) fail('the answer to the asking request is still off: ' + JSON.stringify(r));
                            setTimeout(function () {
                                relayNow(function (r) {
                                    if (!r.enabled || !r.listening || !r.auto) fail('GET /relay must make the service ask sdbd again: ' + JSON.stringify(r));
                                    choiceStands(dir);
                                });
                            }, 1200);
                        });
                    });
                }, 800);
            }, 2500);
        });
    });
}
// 3. Turned off in Settings: a choice. Asking leaves it off, with sdbd taking loopback all along.
function choiceStands(dir) {
    call('POST', '/settings', JSON.stringify({ relay: { enabled: false } }), function (e, code, j) {
        if (e || code !== 200 || j.relay.enabled || j.relay.chosen !== true) fail('turning it off: ' + code + ' ' + JSON.stringify(j));
        setTimeout(function () {
            relayNow(function () {
                setTimeout(function () {
                    relayNow(function (r) {
                        if (r.enabled || r.listening) fail('asking must not turn a relay back on that Settings turned off: ' + JSON.stringify(r));
                        stop();
                        console.log('PASS');
                        console.log('  no sdbd at start, there a little later: the probe is repeated and the relay turns itself on; the off line is logged once');
                        console.log('  loopback turned away until the waits are used up: no more probes by themselves, GET /relay asks sdbd again');
                        console.log('  turned off in Settings: asking leaves it off');
                        process.exit(0);
                    });
                }, 800);
            });
        }, 500);
    });
}
