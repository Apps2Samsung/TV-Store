/* Which of the TV's addresses a phone is given: the one a phone reached, then the screen's active
 * connection, then a guess that prefers a home network range and avoids a self-assigned address. */
'use strict';
var o = require('../tizen-app/service/ownaddr.js');
function fail(m) { console.error('FAIL: ' + m); process.exit(1); }
function v4(a, internal) { return { address: a, family: 'IPv4', internal: !!internal }; }
function eq(got, ip, why, others, what) {
    if (got.ip !== ip || got.why !== why || got.others.join(',') !== others.join(',')) fail(what + ': ' + JSON.stringify(got));
}
var LO = { lo: [v4('127.0.0.1', true), { address: '::1', family: 'IPv6', internal: true }] };
function ifs(more) { var out = { lo: LO.lo }; for (var k in more) out[k] = more[k]; return out; }

eq(o.pick(LO), null, 'none', [], 'no network');
eq(o.pick(null), null, 'none', [], 'no list at all');
eq(o.pick(ifs({ wlan0: [v4('192.168.1.42')] })), '192.168.1.42', 'only', [], 'one address');
// Wi-Fi Direct listed first: the home network address is the guess, the other is offered after it.
var two = ifs({ p2p0: [v4('192.168.49.1')], wlan0: [v4('192.168.1.42')] });
eq(o.pick(two), '192.168.49.1', 'guess', ['192.168.1.42'], 'two home ranges: the system\'s order, the other offered');
eq(o.pick(two, { screen: '192.168.1.42' }), '192.168.1.42', 'screen', ['192.168.49.1'], 'the screen\'s active connection');
eq(o.pick(two, { screen: '192.168.1.42', reached: '::ffff:192.168.49.1' }), '192.168.49.1', 'reached', ['192.168.1.42'], 'what a phone reached wins');
// A cable adapter without a network gave itself an address: never before a real one.
var self = ifs({ eth0: [v4('169.254.10.7')], wlan0: [v4('10.0.0.8')] });
eq(o.pick(self), '10.0.0.8', 'guess', ['169.254.10.7'], 'self-assigned goes last');
eq(o.pick(self, { screen: '169.254.10.7' }), '10.0.0.8', 'guess', ['169.254.10.7'], 'a self-assigned screen address is no hint');
eq(o.pick(ifs({ eth0: [v4('169.254.10.7')] })), '169.254.10.7', 'only', [], 'self-assigned when there is nothing else');
// A public address next to a home one; hints the TV no longer has are dropped.
var pub = ifs({ eth0: [v4('84.12.3.4')], wlan0: [v4('172.20.1.9')] });
eq(o.pick(pub, { reached: '192.168.1.5', screen: '192.168.1.6' }), '172.20.1.9', 'guess', ['84.12.3.4'], 'old hints are dropped');
eq(o.pick(ifs({ a: [v4('192.168.1.2'), v4('192.168.1.2')] })), '192.168.1.2', 'only', [], 'one address listed twice');
if (o.clean('::FFFF:10.0.0.1') !== '10.0.0.1') fail('clean');
console.log('PASS: reached, then the screen, then a guess; self-assigned last; no address is null, never "null"');
