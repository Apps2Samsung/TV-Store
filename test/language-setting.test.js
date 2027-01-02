/* Language in Settings, against the real page script (page-harness.js) and the real lang/es.json.
 * TV-Store shows the TV's language; the row opens a page with every choice on a line of its own,
 * English too, and the pick stays over the TV's language at the next start.
 * Written for the TV's Node 4.4.3: no async functions. */
'use strict';
var fs = require('fs'), path = require('path');
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;
var ES = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'lang', 'es.json'), 'utf8'));

function eq(a, b, what) { if (a !== b) fail(what + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); }
function has(html, text, what) { if (html.indexOf(text) < 0) fail(what + ': no ' + JSON.stringify(text)); }

var catalog = { schemaVersion: 1, providers: [{ id: 'moonfin', ok: true, url: 'https://api.github.com/repos/x/moonfin/releases', releases: [{ assets: [{ name: 'Moonfin.wgt', browser_download_url: 'https://dl.test/Moonfin.wgt', digest: 'sha256:' + new Array(65).join('a'), package_id: 'MoonPkg001', app_id: 'MoonPkg001.App', package_version: '1.1.0' }] }] }] };
function service(code) { return code === 'es' ? { ok: true, language: 'es', name: ES.name, texts: ES.texts, stamp: 'bundled:1', from: 'bundled', checking: false } : { ok: true, language: code, texts: {}, stamp: '', from: 'none', checking: false }; }
function opts(more) {
    var o = { catalog: catalog, installed: { A2STVStore: '0.0.0' }, lang: service, langs: [{ code: 'es', name: ES.name }] };
    Object.keys(more).forEach(function (k) { o[k] = more[k]; });
    return o;
}
function open(p) { p.press('', { 'data-act': 'langopen', 'data-k': 'langopen' }); }
function pick(p, code) { p.press('', { 'data-lang': code, 'data-k': 'lang:' + code }); }
function count(html, what) { return html.split(what).length - 1; }

var tests = [];
function test(name, fn) { tests.push([name, fn]); }

test('a Spanish TV: the row says Same as the TV and opens the page, where English and Spanish are picked', function (done) {
    var p = page(opts({ language: 'es-ES' }));
    p.settle(function () {
        eq(p.el('stateText').textContent, 'Lista', 'the TV\u2019s language at the start');
        p.press('gear');
        p.settle(function () {
            has(p.html('sheet'), 'data-act="langopen"', 'the row');
            has(p.html('sheet'), '(' + ES.name + ')', 'Same as the TV names the TV\u2019s language');
            has(p.html('sheet'), '>Idioma<', 'the row in Spanish');
            if (p.html('sheet').indexOf('data-opt="language"') >= 0) fail('the row still steps through the languages');
            open(p);
            p.settle(function () {
                var html = p.html('sheet');
                eq(count(html, 'data-lang="'), 3, 'the choices: Same as the TV, English, Spanish');
                has(html, 'data-lang=""', 'Same as the TV'); has(html, 'data-lang="en"', 'English'); has(html, 'data-lang="es"', 'Spanish');
                eq(count(html, 'class="radio on"'), 1, 'one choice marked');
                has(html, 'class="opt f picked" tabindex="0" data-k="lang:"', 'Same as the TV is the one in use');
                pick(p, 'en');
                p.settle(function () {
                    eq(p.stored('a2s.store.settings').language, 'en', 'the pick is kept');
                    eq(p.el('stateText').textContent, 'Ready', 'the page in English');
                    has(p.html('sheet'), '>Language<', 'the page of choices stays open, in English');
                    has(p.html('sheet'), 'class="opt f picked" tabindex="0" data-k="lang:en"', 'English marked');
                    eq(p.stored('a2s.lang'), null, 'no kept texts in English');
                    pick(p, 'es');
                    p.settle(function () {
                        eq(p.stored('a2s.store.settings').language, 'es', 'Spanish picked');
                        eq(p.el('stateText').textContent, 'Lista', 'the page in Spanish');
                        has(p.html('sheet'), '>Idioma<', 'the choices in Spanish');
                        pick(p, '');
                        p.settle(function () {
                            eq(p.stored('a2s.store.settings').language, '', 'back to the TV\u2019s own');
                            eq(p.el('stateText').textContent, 'Lista', 'the TV\u2019s language again');
                            pick(p, 'xx');
                            eq(p.stored('a2s.store.settings').language, '', 'a language that is not a choice is not taken');
                            p.key(10009);
                            p.settle(function () { has(p.html('sheet'), 'data-act="langopen"', 'RETURN goes back to Settings'); done(); });
                        });
                    });
                });
            });
        });
    });
});
test('English picked on a Spanish TV: English from the first screen, and the TV\u2019s language does not take it back', function (done) {
    var p = page(opts({ language: 'es-ES', locale: 'es_ES', storage: { 'a2s.store.settings': { language: 'en' } } }));
    p.settle(function () {
        eq(p.el('stateText').textContent, 'Ready', 'the state');
        eq(p.asked.filter(function (x) { return x.indexOf('/lang/') === 0; }).length, 0, 'asked for a language file');
        done();
    });
});
test('Spanish picked on an English TV: the page in Spanish', function (done) {
    var p = page(opts({ language: 'en-US', storage: { 'a2s.store.settings': { language: 'es' } } }));
    p.settle(function () {
        eq(p.el('stateText').textContent, 'Lista', 'the state');
        p.press('gear');
        p.settle(function () { has(p.html('sheet'), '>' + ES.name + '<', 'the row names Spanish'); done(); });
    });
});
test('an English TV with no pick: Same as the TV (English)', function (done) {
    var p = page(opts({ language: 'fr-FR' }));
    p.settle(function () {
        p.press('gear');
        p.settle(function () { has(p.html('sheet'), 'Same as the TV (English)', 'a TV language without a file comes to English'); done(); });
    });
});

var WD = setTimeout(function () { fail('watchdog (20 s)'); }, 20000);
(function next(i) {
    if (i === tests.length) { clearTimeout(WD); console.log('language-setting: ' + tests.length + ' tests passed'); return; }
    tests[i][1](function () { console.log('ok   ' + tests[i][0]); next(i + 1); });
})(0);
