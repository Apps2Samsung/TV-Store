/* An update under a service the TV keeps running (a 2026 set, Tizen 10): the process and its code
 * stay, and starting the service again only calls onRequest of the old code. The old service ends
 * itself with exit(), after which the next start loads the code that is on the TV, and the screen
 * starts it. Where exit() is not there or does nothing, a service that let go of its port takes it
 * back. ES5, runs on Node 4.4.3 too. */
'use strict';
var cp = require('child_process'), fs = require('fs'), http = require('http'), os = require('os'), path = require('path');

// The TV: one process that loads the service, keeps it, and drops it only when it calls exit().
// argv: host, the service file, what exit() does ('works', 'nothing', 'missing').
if (process.argv[2] === 'host') {
    var file = process.argv[3], service = null;
    if (process.argv[4] !== 'missing') global.tizen = { application: { getCurrentApplication: function () {
        return { appInfo: { id: 'A2STVStore.sdbservice' }, exit: function () {
            console.log('host: exit()');
            if (process.argv[4] === 'nothing') return;
            var s = service; service = null; delete require.cache[require.resolve(file)];
            s.onExit();
        } };
    } } };
    var start = function () {
        if (!service) { service = require(file); service.onStart(); }
        service.onRequest();
    };
    process.on('message', start);
    start();
    return;
}

var root = path.join(os.tmpdir(), 'a2s-restart-' + process.pid + '-' + Date.now()), tv = null;
var WD = setTimeout(function () { fail('watchdog (60 s)'); }, 60000);
function fail(m) { console.error('FAIL: ' + m + (tv ? '\n' + tv.text : '')); if (tv) tv.kill(); process.exit(1); }
var dir = root;
['', 'A2STVStore', 'res', 'wgt', 'service'].forEach(function (d) { dir = path.join(dir, d); fs.mkdirSync(dir); });
var file = path.join(dir, 'index.js'), built = path.join(root, 'built.js'), data;
cp.execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'bundle-service.js'), built]);
var code = fs.readFileSync(built, 'utf8');
function put(n) { fs.writeFileSync(file, code.replace("log('TV-Store service on port '", "log('code " + n + " runs'); log('TV-Store service on port '")); }

function boot(exit) {
    data = path.join(root, 'data-' + exit); fs.mkdirSync(data); put(1);
    tv = cp.fork(__filename, ['host', file, exit], { env: { HOME: data, TMPDIR: data, TMP: data, TEMP: data, PATH: process.env.PATH, A2S_SDB_PORT: '1', A2S_AUTO_WAIT: '600000' }, silent: true });
    tv.text = '';
    tv.stdout.on('data', function (d) { tv.text += d; });
    tv.stderr.on('data', function (d) { tv.text += d; });
}
function off(cb) { tv.on('exit', function () { tv = null; cb(); }); tv.kill(); }
function call(method, p, body, cb) {
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, agent: false }, function (res) { var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { cb(res.statusCode, JSON.parse(b)); }); });
    req.on('error', function () { cb(0, {}); });
    req.end(body);
}
function up(done) { call('GET', '/ping', null, function (c) { done(c === 200); }); }
function down(done) { call('GET', '/ping', null, function (c) { done(c === 0); }); }
function runs(n) { return function (done) { done(tv.text.indexOf('code ' + n + ' runs') >= 0); }; }
function count(t) { return tv.text.split(t).length - 1; }
function until(what, test, cb) { var n = 0; (function turn() { test(function (ok) { if (ok) return cb(); if (++n > 100) fail(what); setTimeout(turn, 100); }); })(); }
function token() { return fs.readFileSync(path.join(data, '.a2s-upload-token'), 'utf8').trim(); }
// As a service that started later does: its token in the file, and then the question for the port.
function letGo(cb) {
    fs.writeFileSync(path.join(data, '.a2s-upload-token'), 'later');
    call('POST', '/handover', JSON.stringify({ token: 'later' }), function (c, j) { if (!j.ok) fail('no handover: ' + JSON.stringify(j)); until('the port stayed open', down, cb); });
}

function updated(cb) {
    boot('works');
    until('never answered', up, function () {
        var pid = tv.pid; put(2);
        call('GET', '/ping', null, function (c, j) {
            if (c !== 503 || j.code !== 'RESTARTING') fail('the old code goes on after an update: ' + c + ' ' + JSON.stringify(j));
            // Asked again before it is gone: still not "ready", and exit() is called once.
            call('GET', '/ping', null, function (c2) {
                if (c2 === 200) fail('the old code says it is ready while it ends');
                until('the old service did not close its port', down, function () {
                    tv.send('start');
                    until('the new code does not run', runs(2), function () {
                        until('the new service does not answer', up, function () {
                            if (tv.pid !== pid || count('host: exit()') !== 1) fail('not one exit in one process');
                            stuck(cb);
                        });
                    });
                });
            });
        });
    });
}
// The state a 2026 set was in: the service runs, without its port.
function stuck(cb) {
    letGo(function () {
        put(3); tv.send('start');
        until('a service without its port did not end itself', function (done) { done(count('host: exit()') === 2); }, function () {
            tv.send('start');
            until('the new code does not run after that', runs(3), function () { until('no answer after that', up, function () { off(cb); }); });
        });
    });
}
function noExit(how, cb) {
    boot(how);
    until(how + ': never answered', up, function () {
        var mine = token();
        letGo(function () {
            tv.send('start');
            if (how === 'nothing') tv.send('start');
            until('exit ' + how + ': the service did not take its port back', up, function () {
                if (token() !== mine) fail('exit ' + how + ': the token file does not hold the token of the service on the port');
                if (how === 'nothing') return off(cb);
                put(2);
                call('GET', '/ping', null, function (c) { if (c !== 200) fail('a service that cannot end itself stopped answering: ' + c); off(cb); });
            });
        });
    });
}
// The screen: no start while a service answers, also not while the old one says RESTARTING; one
// start once nothing is on the port.
function screen(cb) {
    var launches = 0, said = [503, 503, 0];
    function open(status) {
        return require('./page-harness.js').page({
            catalog: { schemaVersion: 1, providers: [] }, installed: {}, status: status,
            launched: function () { if (said.length) fail('the screen started the service while the old one was there'); launches++; },
            answer: function (m, q) { return q === '/ping' && said.length ? { ok: false, code: 'RESTARTING', error: 'x' } : null; }
        });
    }
    var p = open(function (q) { return q !== '/ping' ? 200 : said.length ? said.shift() : launches ? 200 : 0; });
    until('the screen did not start the new service', function (done) { done(launches === 1 && p.asked.indexOf('/catalog') >= 0); }, function () {
        var q = open(null);
        until('the screen did not come up with a service that runs', function (done) { done(q.asked.indexOf('/catalog') >= 0); }, function () {
            if (launches !== 1) fail('the screen started a service that already answers');
            cb();
        });
    });
}
updated(function () { noExit('missing', function () { noExit('nothing', function () { screen(function () {
    clearTimeout(WD);
    try { cp.execSync('rm -rf ' + JSON.stringify(root)); } catch (e) {}
    console.log('PASS: after an update the old service ends itself and the screen starts the new one; one that cannot end itself takes its port back');
    process.exit(0);
}); }); }); });
