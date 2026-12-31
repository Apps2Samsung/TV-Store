/* An installer on the TV itself: the second kind of plugin (#215).
 *
 * The first kind (plugins.js) is a space in the store, fetched from an address, and may install
 * nothing. This kind is the other way round: a program that already runs on this TV, with the
 * rights to install, that TV-Store hands its installs to. A rooted set's own package broker is one;
 * an app that holds the TV's developer connection and shares it is another.
 *
 * TV-Store holds nothing about any one installer. It speaks one small protocol of its own, and
 * whoever answers it on this TV's socket is the installer:
 *
 *   - a Unix stream socket at /run/tv-store/installer.sock, owned by root. Nothing is fetched, and
 *     only root can put a socket there, so the program behind it has every right on the set already;
 *   - one request per connection: one line of JSON in, one line of JSON back, then the installer
 *     closes;
 *   - every request carries { "tvstore": 1, "method": "<name>" }, every answer
 *     { "tvstore": 1, "ok": true, ... } or { "tvstore": 1, "ok": false, "code", "message" }.
 *
 *   hello      who the installer is and what it does:
 *              { ok, id, name, by, version, about,          id: 2 to 32 of a-z 0-9 -
 *                signs: true|false,                         true: it signs the package itself
 *                levels: ["public", "partner"],             what it can sign (with signs)
 *                author: "<sha-256 hex>",                   its author certificate (with signs, optional)
 *                prompts: true|false,                       true: it asks on the TV's screen per install
 *                types: ["wgt", "tpk", "apk"],                apk: an Android app, as it is (0.3.81)
 *                methods: ["install", "uninstall", "list"], install is required
 *                maxBytes, waitMs }                         both optional
 *   install    { path, type, package, app, name, version, signed, waitMs }
 *              -> { ok, package, version, signed, log }
 *   uninstall  { package, app, name, waitMs } -> { ok, log }
 *   list       -> { ok, apps: [{ app, package, name, version, type, removable, size }] }
 *
 * A refusal names one of these codes, with a sentence for the person at the TV in "message" and,
 * when it has them, the TV's own installer words in "log" ("install failed[118, -12], reason: ..."),
 * which TV-Store reads the way it reads sdbd's:
 *   CERT_MISMATCH   the app is on the TV, installed with another certificate
 *   DENIED          the person at the TV said no on the installer's prompt
 *   PROMPT_TIMEOUT  nobody answered the prompt
 *   BUSY            the installer is doing something else
 *   TOO_LARGE       the package is larger than the installer takes
 *   TV_OWN_APP      the app belongs to the TV, or to the installer, and stays
 *   NOT_INSTALLED   uninstall: the app is not on this TV
 *   REFUSED         the installer does not take this package, for the reason in "message"
 *   FAILED          anything else
 *
 * docs/plugins.md has the same in full, and docs/plugin-template/installer.js is one that runs.
 * Pure Node (net, fs), ES5 for the TV's Node 4.4.3. test/installer-plugin.test.js. */
'use strict';
var net = require('net');
var fs = require('fs');
var refusals = require('./refusal.js');

var PROTOCOL = 1;
// A2S_INSTALLER_SOCKET points a test at a socket of its own; '' turns the lookup off. A socket
// named that way is not asked who owns it: the test that made it is not root.
var FROM_ENV = process.env.A2S_INSTALLER_SOCKET !== undefined;
var SOCKET = FROM_ENV ? process.env.A2S_INSTALLER_SOCKET : '/run/tv-store/installer.sock';
var MAX_REPLY = 2 * 1024 * 1024;
var HELLO_WAIT = 3000, LIST_WAIT = 20000, WAIT = 5 * 60 * 1000, WAIT_MIN = 30 * 1000, WAIT_MAX = 15 * 60 * 1000;
// A reply may take this much longer than the installer was told it has: its own clock decides.
var MARGIN = 15000;
var ID = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/;
var SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
var METHODS = ['install', 'uninstall', 'list'];
// What an installer may take. An .apk is an Android app: TV-Store cannot sign or read one, so it
// only ever goes to an installer that names it, as it was sent.
var TYPES = ['wgt', 'tpk', 'apk'];

function coded(code, message) { var e = new Error(message); e.code = code; return e; }
// A text of the installer's, as the screen may show it: no control characters, and an end.
function text(v, max) { return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''; }

// Whether there is a socket to ask: { ok } or { ok: false, why }. No socket at all is the usual
// case and has no why.
function present(sock) {
    var p = sock !== undefined ? sock : SOCKET, st;
    if (!p) return { ok: false, why: null };
    try { st = fs.statSync(p); } catch (e) { return { ok: false, why: null }; }
    if (!st.isSocket()) return { ok: false, why: p + ' is not a socket' };
    if (!FROM_ENV && sock === undefined && st.uid !== 0) return { ok: false, why: p + ' is not owned by root (it belongs to user ' + st.uid + '), so TV-Store does not take what listens there for an installer' };
    return { ok: true, why: null };
}

// One request, one answer: cb(err, reply). An err from here means the installer could not be
// asked or did not answer in a form TV-Store reads (err.transport): the caller may then go the
// way it went before there was an installer. What the installer said is in reply, ok or not.
function call(method, fields, waitMs, cb, sock) {
    var p = sock !== undefined ? sock : SOCKET;
    function gone(code, message) { var e = coded(code, message); e.transport = true; return e; }
    if (!p) return cb(gone('INSTALLER_GONE', 'there is no installer on this TV'));
    var req = { tvstore: PROTOCOL, method: method }, k;
    for (k in fields) if (Object.prototype.hasOwnProperty.call(fields, k) && fields[k] !== undefined) req[k] = fields[k];
    var done = false, chunks = [], bytes = 0, s;
    function fin(err, reply) {
        if (done) return;
        done = true;
        try { if (s) s.destroy(); } catch (e) {}
        cb(err, reply);
    }
    function parse() {
        var r;
        try { r = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return fin(gone('INSTALLER_GONE', 'the installer on this TV answered something that is not JSON')); }
        if (!r || typeof r !== 'object' || Array.isArray(r)) return fin(gone('INSTALLER_GONE', 'the installer on this TV answered something that is not an object'));
        fin(null, r);
    }
    try { s = net.createConnection(p); } catch (e) { return fin(gone('INSTALLER_GONE', 'the installer on this TV could not be reached (' + (e.code || e.message) + ')')); }
    s.setTimeout(waitMs, function () { fin(gone('INSTALLER_SILENT', 'the installer on this TV did not answer within ' + Math.round(waitMs / 1000) + ' s')); });
    s.on('error', function (e) { fin(gone('INSTALLER_GONE', 'the installer on this TV could not be reached (' + (e.code || e.message) + ')')); });
    s.on('connect', function () { try { s.write(JSON.stringify(req) + '\n'); } catch (e) { fin(gone('INSTALLER_GONE', e.message)); } });
    s.on('data', function (d) {
        if (done) return;
        bytes += d.length;
        if (bytes > MAX_REPLY) return fin(gone('INSTALLER_GONE', 'the installer on this TV answered more than ' + MAX_REPLY + ' bytes'));
        var nl = -1;
        for (var i = 0; i < d.length; i++) if (d[i] === 0x0a) { nl = i; break; }
        if (nl < 0) return chunks.push(d);
        chunks.push(d.slice(0, nl));
        parse();
    });
    s.on('end', function () {
        if (done) return;
        if (!bytes) return fin(gone('INSTALLER_GONE', 'the installer on this TV closed the connection without an answer'));
        parse();
    });
}

// The answer to hello as the fixed set of fields the service and the screen use, or a throw with
// a sentence that says what is wrong with it. Nothing of it is passed on unchecked.
function check(r) {
    if (!r || r.ok !== true) throw new Error('it refused to say who it is' + (r && (r.message || r.code) ? ' (' + text(String(r.message || r.code), 120) + ')' : ''));
    if (r.tvstore !== PROTOCOL) throw new Error('it speaks version ' + text(String(r.tvstore), 12) + ' of the installer protocol, and this TV-Store speaks version ' + PROTOCOL);
    if (typeof r.id !== 'string' || !ID.test(r.id)) throw new Error('its "id" must be 2 to 32 of a-z, 0-9 and -');
    var name = text(r.name, 40);
    if (!name) throw new Error('it gives no "name"');
    var methods = Array.isArray(r.methods) ? METHODS.filter(function (m) { return r.methods.indexOf(m) >= 0; }) : [];
    if (methods.indexOf('install') < 0) throw new Error('its "methods" do not have "install"');
    var types = Array.isArray(r.types) ? TYPES.filter(function (t) { return r.types.indexOf(t) >= 0; }) : [];
    if (!types.length) throw new Error('its "types" have none of "wgt", "tpk" and "apk"');
    var signs = r.signs === true;
    var levels = signs && Array.isArray(r.levels) ? ['public', 'partner'].filter(function (l) { return r.levels.indexOf(l) >= 0; }) : [];
    if (signs && !levels.length) throw new Error('it signs, and its "levels" have neither "public" nor "partner"');
    var wait = typeof r.waitMs === 'number' && r.waitMs >= WAIT_MIN && r.waitMs <= WAIT_MAX ? Math.round(r.waitMs) : WAIT;
    return { id: r.id, name: name, by: text(r.by, 40), version: text(r.version, 24), about: text(r.about, 200),
             signs: signs, levels: levels, author: signs && /^[0-9a-f]{64}$/i.test(String(r.author || '')) ? String(r.author).toLowerCase() : '',
             prompts: r.prompts === true, types: types, methods: methods,
             maxBytes: typeof r.maxBytes === 'number' && r.maxBytes > 0 ? Math.floor(r.maxBytes) : 0, waitMs: wait };
}

// Who listens: cb(err, info). err.message says why this is no installer TV-Store can use.
function hello(cb, sock) {
    call('hello', {}, HELLO_WAIT, function (err, r) {
        if (err) return cb(err);
        var info;
        try { info = check(r); } catch (e) { return cb(coded('INSTALLER_BAD', e.message)); }
        cb(null, info);
    }, sock);
}

function label(o) { return (o && (o.name || o.file || o.packageId || o.package)) || 'This app'; }
// A refusal as TV-Store says it: { code, message } from the installer's answer. `what` is
// 'install' or 'uninstall', `info` the installer, `o` what was asked for.
function refusal(r, what, info, o) {
    var code = text(String((r && r.code) || 'FAILED'), 40).toUpperCase(), said = text(r && r.message, 300), log = typeof (r && r.log) === 'string' ? r.log.slice(-4000) : '';
    var who = info.name, app = label(o), tail = said ? ' ' + who + ' says: ' + said : '';
    // The TV's own words, when the installer passes them on, are read like sdbd's.
    var tv = what === 'install' && code !== 'CERT_MISMATCH' ? refusals.FAILED.exec(log) : null;
    if (tv) { var t = refusals.refusal(tv[1], tv[2], o); return coded(t.code, t.message); }
    if (code === 'CERT_MISMATCH') return coded('CERT_MISMATCH', app + ' is on this TV already, installed with another certificate than the one ' + (info.signs ? who + ' signs with' : 'it was signed with now') + '. The TV only updates an app with the certificate that installed it: let TV-Store remove the old copy and install it again.' + tail);
    if (code === 'DENIED') return coded('INSTALLER_DENIED', (what === 'install' ? app + ' was not installed' : app + ' stays on this TV') + ': the answer on ' + who + '\u2019s question on the TV was no.');
    if (code === 'PROMPT_TIMEOUT') return coded('INSTALLER_TIMEOUT', (what === 'install' ? app + ' was not installed' : app + ' stays on this TV') + ': nobody answered ' + who + '\u2019s question on the TV in time. Try again and answer it there.');
    if (code === 'BUSY') return coded('BUSY', who + ' is busy with another app or another question. Try again when it is done.' + tail);
    if (code === 'TOO_LARGE') return coded('TOO_LARGE', app + ' is larger than ' + who + ' takes.' + tail);
    if (code === 'TV_OWN_APP') return coded('TV_OWN_APP', app + ' belongs to the TV or to ' + who + ', which keeps it.' + tail);
    if (code === 'REFUSED') return coded('INSTALLER_REFUSED', who + ' does not ' + (what === 'install' ? 'install ' : 'remove ') + app + '.' + tail);
    var words = text(log, 200);
    return coded(what === 'install' ? 'INSTALL_FAILED' : 'UNINSTALL_FAILED', who + ' did not ' + (what === 'install' ? 'install ' : 'remove ') + app + (code !== 'FAILED' ? ' [' + code + ']' : '') + '.' + tail + (words && words !== said ? ' (' + words + ')' : ''));
}

// o: { path, type, packageId, appId, name, version, signed }. cb(err, { package, version, signed, log }).
// An err with .transport: the installer was not reached, nothing was installed.
function install(info, o, cb, sock) {
    call('install', { path: String(o.path), type: TYPES.indexOf(o.type) >= 0 ? o.type : 'wgt', package: o.packageId || '', app: o.appId || '', name: text(o.name, 80), version: text(o.version, 40), signed: o.signed === true, waitMs: info.waitMs }, info.waitMs + MARGIN, function (err, r) {
        if (err) return cb(err);
        if (r.ok !== true) return cb(refusal(r, 'install', info, o));
        cb(null, { package: text(r.package, 128), version: text(r.version, 40), signed: r.signed === true, log: typeof r.log === 'string' ? r.log.slice(-4000) : '' });
    }, sock);
}

// o: { packageId, appId, name }. cb(err, { gone, already, log }).
function uninstall(info, o, cb, sock) {
    call('uninstall', { package: o.packageId || '', app: o.appId || '', name: text(o.name, 80), waitMs: info.waitMs }, info.waitMs + MARGIN, function (err, r) {
        if (err) return cb(err);
        if (r.ok === true) return cb(null, { gone: true, already: false, log: typeof r.log === 'string' ? r.log.slice(-4000) : '' });
        if (text(String(r.code || ''), 40).toUpperCase() === 'NOT_INSTALLED') return cb(null, { gone: true, already: true, log: '' });
        cb(refusal(r, 'uninstall', info, o));
    }, sock);
}

// The installer's apps in the form the TV's own listing is read into (tvapps.parse), with the
// package id next to it: [{ id, pkgid, title, storeId, version, installed, size, removable, type }].
function apps(list) {
    var out = [], seen = {};
    (Array.isArray(list) ? list : []).slice(0, 2000).forEach(function (a) {
        if (!a || typeof a !== 'object') return;
        var pkg = typeof a.package === 'string' && SAFE_ID.test(a.package) ? a.package : '', id = typeof a.app === 'string' && SAFE_ID.test(a.app) ? a.app : pkg;
        if (!id || seen.hasOwnProperty(id)) return;
        seen[id] = true;
        out.push({ id: id, pkgid: pkg, title: text(a.name, 120) || id, storeId: '', version: text(a.version, 40), installed: '',
                   size: typeof a.size === 'number' && a.size > 0 ? Math.floor(a.size) : 0, removable: a.removable !== false, type: a.type === 'tpk' ? 'tpk' : a.type === 'wgt' ? 'wgt' : '' });
    });
    return out;
}
function list(info, cb, sock) {
    call('list', {}, LIST_WAIT, function (err, r) {
        if (err) return cb(err);
        if (r.ok !== true || !Array.isArray(r.apps)) return cb(coded('NO_LISTING', info.name + ' did not list the apps on this TV' + (text(r.message, 200) ? ' (' + text(r.message, 200) + ')' : '') + '.'));
        cb(null, apps(r.apps));
    }, sock);
}

module.exports = { PROTOCOL: PROTOCOL, socket: SOCKET, present: present, call: call, check: check, hello: hello, install: install, uninstall: uninstall, list: list, apps: apps, refusal: refusal };
