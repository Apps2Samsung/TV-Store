/* IPv4 failover for outbound HTTP(S) fetches.
 *
 * Some ISPs drop TCP SYN packets to individual shared CDN IPs (e.g. one address in GitHub's
 * 185.199.108-111.133 pool) while the remaining A records work fine. Node's default http/https
 * lookup tries only the first IPv4 returned by DNS and waits for the OS TCP SYN timeout (~2 min).
 *
 * This module resolves all IPv4 addresses, skips any IP that recently timed out or failed to
 * connect, enforces a short connect-phase timeout, and lets callers retry on the next healthy IP.
 * ES5 only so it runs on Node 4.4.3 as well as Node 18/20.
 */
'use strict';
var dns = require('dns');

var TTL_MS = 10 * 60 * 1000;
var BAD = {};

function isBad(ip, now) {
    if (!ip || !BAD.hasOwnProperty(ip)) return false;
    var t = typeof now === 'number' ? now : Date.now();
    if (t - BAD[ip] > TTL_MS) { delete BAD[ip]; return false; }
    return true;
}

function markBad(ip, now) {
    if (!ip) return;
    BAD[ip] = typeof now === 'number' ? now : Date.now();
}

function pickPool(addrs, now) {
    if (!addrs || !addrs.length) return [];
    var good = addrs.filter(function (a) { return !isBad(a.address, now); });
    return good.length ? good : addrs;
}

function makeLookup(state, dnsLookup) {
    var lookupFn = dnsLookup || dns.lookup;
    return function (host, options, cb) {
        if (typeof options === 'function') { cb = options; options = {}; }
        options = options || {};
        lookupFn(host, { all: true, family: 4 }, function (err, addrs) {
            if (err || !addrs || !addrs.length) return lookupFn(host, options, cb);
            var good = addrs.filter(function (a) { return !isBad(a.address); });
            var pool = good.length ? good : addrs;
            if (state) { state.lastIp = pool[0].address; state.poolSize = good.length; }
            if (options.all) return cb(null, pool);
            cb(null, pool[0].address, pool[0].family || 4);
        });
    };
}

function attachConnectTimeout(req, state, ms) {
    var ct = null;
    function clear() { if (ct) { clearTimeout(ct); ct = null; } }
    req.on('socket', function (s) {
        if (!s || s._connecting === false) return;
        ct = setTimeout(function () {
            ct = null;
            var ip = (s && s.remoteAddress) || (state && state.lastIp) || '';
            var e = new Error('connect timeout' + (ip ? ' ' + ip : ''));
            e.code = 'ETIMEDOUT';
            if (typeof s.destroy === 'function') s.destroy(e);
            else req.abort();
        }, ms);
        s.once('connect', clear);
        s.once('close', clear);
        s.once('error', clear);
    });
    req.once('response', clear);
    req.once('close', clear);
}

function reset() { BAD = {}; }

module.exports = { TTL_MS: TTL_MS, isBad: isBad, markBad: markBad, pickPool: pickPool, makeLookup: makeLookup, attachConnectTimeout: attachConnectTimeout, reset: reset };
