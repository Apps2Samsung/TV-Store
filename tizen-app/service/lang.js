/* The texts of TV-Store in another language (docs/translations.md).
 *
 * English is in the page itself. Every other language is one file, lang/<code>.json in the
 * TV-Store repository: { "language": "es", "name": "Español", "texts": { "English": "Español" } }.
 * A file reaches a TV in three ways, the newest one wins:
 *   - published: <base>/<code>.json.signed, the file with a generatedAt added, signed like the
 *     catalog (line 1 a base64 RSA-SHA256 signature, then the JSON, catalog.js) and checked with
 *     the catalog's key. A corrected word reaches every TV without a TV-Store update;
 *   - kept: the last published file that verified, as it came, in the data folder. It is checked
 *     again when it is read, so nothing is trusted because of where it lies;
 *   - bundled: the files as they were when this TV-Store was built (lang-bundled.js).
 * A published file older than the kept one is not taken: an old signed file cannot put old texts
 * back. A language nobody translated answers with no texts, and the page stays English.
 *
 * The texts are data: the page escapes every one of them, and an entry with < or > is dropped
 * here, so a text can never become markup.
 */
'use strict';
var fs = require('fs'), path = require('path');
var catalogTrust = require('./catalog.js');

var CODE = /^[a-z]{2,3}$/;
var MAX_BYTES = 512 * 1024, MAX_TEXTS = 4000, MAX_KEY = 1000, MAX_VALUE = 2000;
var FRESH_MS = 10 * 60 * 1000;       // as the catalog: the workflow publishes every 30 minutes
var MISSING_MS = 6 * 3600 * 1000;    // a language that is not published is asked for again after this

// A language file as an object -> { language, name, generatedAt, texts } with only the usable
// entries, or null. code: the language it has to be.
function read(obj, code) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.language !== code) return null;
    var t = obj.texts, out = {}, n = 0;
    if (!t || typeof t !== 'object' || Array.isArray(t)) return null;
    Object.keys(t).forEach(function (k) {
        var v = t[k];
        if (n >= MAX_TEXTS || typeof v !== 'string' || !v || !k || k.length > MAX_KEY || v.length > MAX_VALUE || /[<>]/.test(v)) return;
        out[k] = v; n++;
    });
    var at = typeof obj.generatedAt === 'string' && Date.parse(obj.generatedAt) ? obj.generatedAt : '';
    return { language: code, name: typeof obj.name === 'string' ? obj.name.slice(0, 60) : code, generatedAt: at, texts: out, count: n };
}

// The bytes of <code>.json.signed -> the file, or throws.
function verify(buf, code, publicKeyPem) {
    var env = catalogTrust.envelope(buf);
    if (!env) throw new Error('not signed (no signature line)');
    if (!catalogTrust.signatureOk(env.payload, env.sig, publicKeyPem)) throw new Error('the signature does not match');
    var got = read(JSON.parse(env.payload.toString('utf8')), code);
    if (!got) throw new Error('not a language file for ' + code);
    if (!got.generatedAt) throw new Error('no date');
    return got;
}

// o: { dir, base, key, get(url, cb(err, buf), hops, lim), bundled: { code: file }, log, logv, now }.
// dir null: nothing is kept. base '': nothing is fetched.
function create(o) {
    var dir = o.dir || null, now = o.now || Date.now, bundled = o.bundled || {};
    var mem = {}, asked = {}, busy = {};
    if (dir) { try { if (!fs.existsSync(dir)) fs.mkdirSync(dir); } catch (e) { o.log('lang: nothing is kept, cannot create ' + dir + ': ' + e.message); dir = null; } }

    function keptFile(code) { return dir ? path.join(dir, code + '.json.signed') : null; }
    function kept(code) {
        var f = keptFile(code);
        if (!f) return null;
        try { return verify(fs.readFileSync(f), code, o.key); } catch (e) { return null; }
    }
    // What the service has without the network: the kept file, or the bundled one when that is newer
    // (a TV-Store update brings a newer bundle than a file kept long ago) or there is nothing kept.
    function local(code) {
        var k = kept(code), b = bundled.hasOwnProperty(code) ? read(bundled[code], code) : null;
        if (k && (!b || !b.generatedAt || Date.parse(k.generatedAt) >= Date.parse(b.generatedAt))) { k.from = 'kept'; return k; }
        if (b) { b.from = 'bundled'; return b; }
        return null;
    }
    function refresh(code, cb) {
        if (!o.base) return cb();
        if (busy[code]) return busy[code].push(cb);
        busy[code] = [cb];
        function done() { var w = busy[code]; delete busy[code]; asked[code] = now(); w.forEach(function (f) { f(); }); }
        var u = o.base.replace(/\/+$/, '') + '/' + code + '.json.signed';
        o.get(u, function (err, buf) {
            if (err) { o.logv('lang: ' + code + ' did not come: ' + err.message); return done(); }
            var got;
            try { got = verify(buf, code, o.key); } catch (e) { o.log('lang: ' + code + ' refused: ' + e.message); return done(); }
            var have = mem[code];
            if (have && have.generatedAt && Date.parse(got.generatedAt) < Date.parse(have.generatedAt)) { o.log('lang: ' + code + ' from ' + got.generatedAt + ' is older than the one here (' + have.generatedAt + '), not taken'); return done(); }
            got.from = 'published'; mem[code] = got;
            var f = keptFile(code);
            if (f) { try { fs.writeFileSync(f, buf); } catch (e2) { o.log('lang: ' + code + ' could not be kept: ' + e2.message); } }
            o.log('lang: ' + code + ' from ' + got.generatedAt + ', ' + got.count + ' texts');
            done();
        }, 0, { maxBytes: MAX_BYTES, deadlineMs: 30000 });
    }

    // cb({ language, name, stamp, from, texts, checking }) at once with what is here, or with no
    // texts for a language nobody translated. The published file is asked for in the background
    // when the last try is ten minutes old; checking says so, and the page asks once more.
    function texts(code, cb) {
        code = String(code || '').toLowerCase();
        if (!CODE.test(code) || code === 'en') return cb({ language: code, texts: {}, stamp: '', from: 'none', checking: false });
        if (!mem.hasOwnProperty(code)) mem[code] = local(code);
        var due = !!o.base && !busy[code] && (!asked[code] || now() - asked[code] > (mem[code] ? FRESH_MS : MISSING_MS));
        if (due) refresh(code, function () {});
        var m = mem[code];
        cb(m ? { language: code, name: m.name, texts: m.texts, stamp: m.from + ':' + (m.generatedAt || m.count), from: m.from, checking: !!busy[code] }
            : { language: code, texts: {}, stamp: '', from: 'none', checking: !!busy[code] });
    }
    // The languages this TV has a file for: the bundled ones and the ones kept from the published
    // files, each with the name it gives itself. English is the page itself and is not in here.
    function list() {
        var codes = {}, out = [];
        Object.keys(bundled).forEach(function (c) { if (CODE.test(c)) codes[c] = true; });
        if (dir) { try { fs.readdirSync(dir).forEach(function (f) { var m = /^([a-z]{2,3})\.json\.signed$/.exec(f); if (m) codes[m[1]] = true; }); } catch (e) {} }
        Object.keys(codes).sort().forEach(function (c) {
            if (c === 'en') return;
            if (!mem.hasOwnProperty(c)) mem[c] = local(c);
            if (mem[c] && mem[c].count) out.push({ code: c, name: mem[c].name || c });
        });
        return out;
    }
    return { texts: texts, refresh: refresh, list: list };
}

module.exports = { create: create, read: read, verify: verify, CODE: CODE };
