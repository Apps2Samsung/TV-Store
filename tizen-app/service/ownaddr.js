/* Which of this TV's addresses a phone or PC should be given (the QR codes in Settings, the log's
 * address, the pages the service serves).
 *
 * A TV often has more than one: the cable adapter and the Wi-Fi adapter, an adapter for Wi-Fi Direct
 * or screen mirroring that no phone in the home network reaches, or one that gave itself an address
 * (169.254.x.x) because it has no network. The first one the system lists was taken before, and that
 * can be the wrong one. pick() takes, in order:
 *
 *   1. reached: the address a phone or PC last reached this service on. That one is proven to work.
 *   2. screen:  the address of the TV's active connection, as the TV-Store screen read it from Tizen.
 *   3. a guess: an address in a home network range (192.168, 10, 172.16 to 31) before any other,
 *               never a self-assigned one unless there is nothing else.
 *
 * reached and screen count only while the TV still has that address. Pure, ES5, Node 4:
 * test/ownaddr.test.js.
 */
'use strict';

function isV4(a) { return typeof a === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(a); }
function selfAssigned(a) { return /^169\.254\./.test(a); }
function home(a) { return /^192\.168\./.test(a) || /^10\./.test(a) || /^172\.(1[6-9]|2\d|3[01])\./.test(a); }
// "::ffff:192.168.1.5" is how a dual-stack socket names an IPv4 address.
function clean(a) { return String(a || '').replace(/^::ffff:/i, '').trim(); }

// os.networkInterfaces() -> the IPv4 addresses that are not loopback, in the system's order, each once.
function candidates(ifs) {
    var out = [];
    try {
        for (var n in ifs) for (var i = 0; i < ifs[n].length; i++) {
            var a = ifs[n][i];
            if (a && (a.family === 'IPv4' || a.family === 4) && !a.internal && isV4(a.address) && !/^127\./.test(a.address) && out.indexOf(a.address) < 0) out.push(a.address);
        }
    } catch (e) {}
    return out;
}

// -> { ip, why, others }: ip is null when the TV has no address at all; why is 'reached', 'screen',
// 'guess', 'only' or 'none'; others are the remaining candidates, best first, for "try this one too".
function pick(ifs, hints) {
    hints = hints || {};
    var all = candidates(ifs), reached = clean(hints.reached), screen = clean(hints.screen);
    if (!all.length) return { ip: null, why: 'none', others: [] };
    var ranked = all.filter(home).concat(all.filter(function (a) { return !home(a) && !selfAssigned(a); })).concat(all.filter(selfAssigned));
    var ip, why;
    if (all.indexOf(reached) >= 0) { ip = reached; why = 'reached'; }
    else if (all.indexOf(screen) >= 0 && !selfAssigned(screen)) { ip = screen; why = 'screen'; }
    else { ip = ranked[0]; why = all.length === 1 ? 'only' : 'guess'; }
    return { ip: ip, why: why, others: ranked.filter(function (a) { return a !== ip; }) };
}

module.exports = { pick: pick, candidates: candidates, clean: clean };
