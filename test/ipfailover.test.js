/* IPv4 failover: bad IPs are skipped until their TTL expires, all-bad falls back to the full pool,
 * and a hung connect socket is destroyed with ETIMEDOUT after the connect timeout. */
'use strict';
var events = require('events');
var f = require('../tizen-app/service/ipfailover.js');

function fail(m) { console.error('FAIL: ' + m); process.exit(1); }
function a4(ip) { return { address: ip, family: 4 }; }

// 1. pickPool skips bad IPs and respects TTL.
f.reset();
var addrs = [a4('185.199.109.133'), a4('185.199.108.133'), a4('185.199.110.133')];
if (f.pickPool(addrs, 1000)[0].address !== '185.199.109.133') fail('unmarked pool order');
f.markBad('185.199.109.133', 1000);
var pool = f.pickPool(addrs, 2000);
if (pool.length !== 2 || pool[0].address !== '185.199.108.133') fail('bad IP not skipped: ' + JSON.stringify(pool));
// After TTL, the IP is eligible again.
if (f.pickPool(addrs, 1000 + f.TTL_MS + 1).length !== 3) fail('TTL did not expire');
// If every IP is marked bad, fall back to the full list rather than returning empty.
f.reset();
addrs.forEach(function (x) { f.markBad(x.address, 1000); });
if (f.pickPool(addrs, 2000).length !== 3) fail('all-bad fallback failed');

// 2. makeLookup filters bad IPs for both single-address and options.all=true callers.
f.reset();
f.markBad('185.199.109.133');
var fakeDns = function (host, opts, cb) {
    if (opts && opts.all) return cb(null, addrs);
    cb(null, '185.199.109.133', 4);
};
var state = { lastIp: null, poolSize: 0 };
var lookup = f.makeLookup(state, fakeDns);
lookup('release-assets.githubusercontent.com', {}, function (err, ip, fam) {
    if (err || ip !== '185.199.108.133' || fam !== 4 || state.lastIp !== '185.199.108.133' || state.poolSize !== 2) {
        fail('single lookup failed: ' + err + ' ' + ip + ' ' + fam + ' ' + state.lastIp + ' ' + state.poolSize);
    }
});
lookup('release-assets.githubusercontent.com', { all: true }, function (err, list) {
    if (err || !Array.isArray(list) || list.length !== 2 || list[0].address !== '185.199.108.133') {
        fail('all lookup failed: ' + JSON.stringify(list));
    }
});
addrs.forEach(function (x) { f.markBad(x.address); });
var allBadState = { lastIp: null, poolSize: -1 };
var allBadLookup = f.makeLookup(allBadState, fakeDns);
allBadLookup('release-assets.githubusercontent.com', {}, function (err, ip) {
    if (err || ip !== addrs[0].address || allBadState.poolSize !== 0) {
        fail('all-bad poolSize check failed: ' + err + ' ' + ip + ' ' + allBadState.poolSize);
    }
});
f.reset();
var singleState = { lastIp: null, poolSize: 0 };
var singleLookup = f.makeLookup(singleState, function (host, opts, cb) {
    if (opts && opts.all) return cb(null, [a4('10.0.0.1')]);
    cb(null, '10.0.0.1', 4);
});
singleLookup('single.example', {}, function (err, ip) {
    if (err || ip !== '10.0.0.1' || singleState.poolSize !== 1) {
        fail('single-IP poolSize check failed: ' + err + ' ' + ip + ' ' + singleState.poolSize);
    }
});

// 3. attachConnectTimeout destroys a hung socket with ETIMEDOUT, and clears on connect.
var req1 = new events.EventEmitter();
var sock1 = new events.EventEmitter();
sock1._connecting = true;
sock1.remoteAddress = '185.199.109.133';
var destroyedErr = null;
sock1.destroy = function (e) { destroyedErr = e; };
f.attachConnectTimeout(req1, { lastIp: '185.199.109.133' }, 30);
req1.emit('socket', sock1);

var req2 = new events.EventEmitter();
var sock2 = new events.EventEmitter();
sock2._connecting = true;
var sock2Destroyed = false;
sock2.destroy = function () { sock2Destroyed = true; };
f.attachConnectTimeout(req2, { lastIp: '185.199.108.133' }, 30);
req2.emit('socket', sock2);
sock2.emit('connect');

setTimeout(function () {
    if (!destroyedErr || destroyedErr.code !== 'ETIMEDOUT') fail('hung socket not timed out: ' + destroyedErr);
    if (sock2Destroyed) fail('connected socket was wrongly destroyed');
    console.log('PASS: bad IPv4s skipped with TTL, all-bad fallback, lookup all/single, and connect timeout');
}, 80);
