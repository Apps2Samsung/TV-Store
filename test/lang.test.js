/* A language file on its way to the page (tizen-app/service/lang.js, docs/translations.md): the
 * published file is taken only with the catalog key's signature, for the language it was asked as
 * and not older than the one here; it is kept and read again after a restart, checked again; the
 * bundled file stands in until then; and an entry that could become markup never gets through.
 * A throwaway key signs, and get() is a stand-in for the network. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
var lang = require('../tizen-app/service/lang.js');
var Buf = require('../tizen-app/service/compat.js');

function fail(m) { console.error('FAIL: ' + m); process.exit(1); }
function eq(a, b, what) { if (JSON.stringify(a) !== JSON.stringify(b)) fail(what + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); }

var F = path.join(__dirname, 'fixtures');
var key = fs.readFileSync(path.join(F, 'author.key'), 'utf8'), pub = fs.readFileSync(path.join(F, 'author.crt'), 'utf8');
var otherKey = fs.readFileSync(path.join(F, 'distributor.key'), 'utf8');
function file(code, at, texts) { return JSON.stringify({ language: code, name: 'Test', generatedAt: at, texts: texts }); }
function signed(json, k) { return Buf.from(crypto.createSign('RSA-SHA256').update(Buf.from(json, 'utf8')).sign(k || key, 'base64') + '\n' + json, 'utf8'); }

var dir = path.join(os.tmpdir(), 'a2s-lang-' + process.pid + '-' + Date.now());
fs.mkdirSync(dir);
var net = {}, asked = [], logged = [], clock = 1000000;
function make(bundled, noDir) {
    return lang.create({ dir: noDir ? null : dir, base: 'https://x.test/lang/', key: pub, bundled: bundled || {}, now: function () { return clock; },
        get: function (u, cb) { asked.push(u); setImmediate(function () { net[u] ? cb(null, net[u]) : cb(new Error('HTTP 404 for ' + u)); }); },
        log: function (m) { logged.push(m); }, logv: function () {} });
}
function texts(l, code, cb) { l.texts(code, function (t) { setTimeout(function () { cb(t); }, 5); }); }
var URL_ES = 'https://x.test/lang/es.json.signed';

// The file itself: the language it says, texts as strings, nothing that could become markup.
var r = lang.read({ language: 'es', texts: { Cancel: 'Cancelar', Bad: '<b>x</b>', Worse: 'a > b', Empty: '', Num: 3, 'Update to v{0}': 'Actualizar a v{0}' } }, 'es');
eq(r.texts, { Cancel: 'Cancelar', 'Update to v{0}': 'Actualizar a v{0}' }, 'the usable entries');
if (lang.read({ language: 'fr', texts: {} }, 'es')) fail('a file for another language was read');
if (lang.read({ language: 'es', texts: ['x'] }, 'es')) fail('texts as a list was read');
try { lang.verify(signed(file('es', '2027-01-01T10:00:00Z', { A: 'B' }), otherKey), 'es', pub); fail('another key verified'); } catch (e) { if (!/signature/.test(e.message)) fail('another key: ' + e.message); }
try { lang.verify(Buf.from(file('es', '2027-01-01T10:00:00Z', { A: 'B' })), 'es', pub); fail('an unsigned file verified'); } catch (e) {}
try { lang.verify(signed(JSON.stringify({ language: 'es', texts: { A: 'B' } })), 'es', pub); fail('a file without a date verified'); } catch (e) { if (!/date/.test(e.message)) fail('no date: ' + e.message); }

// The languages a TV can offer in Settings: the ones with texts, by the name they give themselves.
eq(make({ es: { language: 'es', name: 'Español', texts: { Cancel: 'Cancelar' } }, nl: { language: 'nl', name: 'Nederlands', texts: { Cancel: 'Annuleren' } },
          de: { language: 'de', name: 'Deutsch', texts: {} }, en: { language: 'en', name: 'English', texts: { A: 'B' } } }, true).list(),
   [{ code: 'es', name: 'Español' }, { code: 'nl', name: 'Nederlands' }], 'the list of languages');

var a = make({ es: { language: 'es', name: 'Español', texts: { Cancel: 'Cancelar' } } });
// English and junk: nothing asked, no texts.
a.texts('en', function (t) { eq([t.texts, t.from], [{}, 'none'], 'English'); });
a.texts('../x', function (t) { eq(t.texts, {}, 'a code that is no code'); });
eq(asked, [], 'nothing fetched for English or junk');

// Nothing published yet: the bundled file at once, and the published one asked for behind it.
texts(a, 'es', function (t) {
    eq([t.texts, t.from, t.language], [{ Cancel: 'Cancelar' }, 'bundled', 'es'], 'the bundled file');
    eq(asked, [URL_ES], 'the published file was asked for');
    // Within ten minutes it is not asked again.
    texts(a, 'es', function () {
        eq(asked.length, 1, 'asked once within ten minutes');
        // Published: taken, and kept.
        net[URL_ES] = signed(file('es', '2027-01-01T10:00:00Z', { Cancel: 'Anular', Back: 'Atrás', X: '<i>' }));
        clock += 11 * 60 * 1000;
        texts(a, 'es', function (t1) {
            eq(t1.from, 'bundled', 'the answer before the fetch came back');
            texts(a, 'es', function (t2) {
                eq([t2.texts, t2.from, t2.stamp], [{ Cancel: 'Anular', Back: 'Atrás' }, 'published', 'published:2027-01-01T10:00:00Z'], 'the published file');
                if (!fs.existsSync(path.join(dir, 'es.json.signed'))) fail('the published file was not kept');
                // An older signed file, another key, another language under this name: none is taken.
                var tries = [signed(file('es', '2026-12-01T10:00:00Z', { Cancel: 'Viejo' })), signed(file('es', '2027-01-02T10:00:00Z', { Cancel: 'Falso' }), otherKey), signed(file('fr', '2027-01-02T10:00:00Z', { Cancel: 'Annuler' }))];
                (function next(i) {
                    if (i === tries.length) return restart();
                    net[URL_ES] = tries[i]; clock += 11 * 60 * 1000;
                    texts(a, 'es', function () { texts(a, 'es', function (t3) { eq(t3.texts.Cancel, 'Anular', 'after a file that must not be taken (' + i + ')'); next(i + 1); }); });
                })(0);
            });
        });
    });
});

// After a restart, without the network: the kept file, checked again; a kept file somebody wrote
// over is not used; and a newer bundle wins over an old kept file.
function restart() {
    net = {};
    var b = make({ es: { language: 'es', texts: { Cancel: 'Cancelar' } } });
    texts(b, 'es', function (t) {
        eq([t.texts.Cancel, t.from], ['Anular', 'kept'], 'the kept file after a restart');
        var c = make({ es: { language: 'es', generatedAt: '2027-02-01T00:00:00Z', texts: { Cancel: 'Nuevo' } } });
        texts(c, 'es', function (t2) {
            eq([t2.texts.Cancel, t2.from], ['Nuevo', 'bundled'], 'a bundle newer than the kept file');
            fs.writeFileSync(path.join(dir, 'es.json.signed'), Buf.from('AAAA\n' + file('es', '2027-03-01T10:00:00Z', { Cancel: 'Escrito' })));
            var d = make({ es: { language: 'es', texts: { Cancel: 'Cancelar' } } });
            texts(d, 'es', function (t3) {
                eq([t3.texts.Cancel, t3.from], ['Cancelar', 'bundled'], 'a kept file that no longer verifies');
                // A language nobody translated: no texts, and not asked for again for hours.
                var n = asked.length;
                texts(d, 'fr', function (t4) {
                    eq([t4.texts, t4.from], [{}, 'none'], 'a language without a file');
                    clock += 60 * 60 * 1000;
                    texts(d, 'fr', function () {
                        eq(asked.length - n, 1, 'a missing language is not asked for every ten minutes');
                        try { fs.unlinkSync(path.join(dir, 'es.json.signed')); fs.rmdirSync(dir); } catch (e) {}
                        console.log('PASS: a language file: signed with the catalog key, its own language, never older, kept and checked again, the bundle underneath, no markup');
                    });
                });
            });
        });
    });
}
