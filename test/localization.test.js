/* TV-Store in another language, against the real page script (page-harness.js) and the real
 * lang/es.json: the language comes from the TV, the texts from the service, English stays for
 * what has no translation and for a language without a file, and no id or action changes.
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
    var o = { catalog: catalog, installed: { A2STVStore: '0.0.0', MoonPkg001: '1.0.0' }, tvApps: [{ id: 'MoonPkg001.App', title: 'Moonfin', version: '1.0.0', size: 3000, removable: true }], lang: service };
    Object.keys(more).forEach(function (k) { o[k] = more[k]; });
    return o;
}
function langAsks(p) { return p.asked.filter(function (x) { return x.indexOf('/lang/') === 0; }); }

// One walk through the page: the header, Settings, On the TV, a search. Returns the last page.
function walk(p, spanish, what, done) {
    p.settle(function () {
        eq(p.el('stateText').textContent, spanish ? 'Lista' : 'Ready', what + ', the state');
        if (spanish) {
            eq(p.el('navStoreLabel').textContent, 'Tienda', what + ', Store');
            eq(p.el('navTvLabel').textContent, 'En la TV', what + ', On the TV');
            eq(p.el('search').attrs.placeholder, 'Buscar aplicaciones', what + ', the search box');
        }
        p.press('gear');
        p.settle(function () {
            has(p.html('sheet'), spanish ? 'Ajustes' : 'Settings', what + ', Settings');
            has(p.html('sheet'), spanish ? 'Mostrar versiones beta' : 'Show beta versions', what + ', a switch');
            has(p.html('sheet'), 'data-opt="showBeta"', what + ', the switch keeps its key');
            p.key(10009);
            p.settle(function () {
                p.press('tabTv');
                p.settle(function () {
                    has(p.html('page'), 'Moonfin', what + ', On the TV');
                    has(p.html('page'), 'data-act="updall"', what + ', Update all keeps its action');
                    has(p.html('page'), spanish ? 'Actualizaciones' : 'Updates', what + ', the group');
                    // A text with a value: the version goes where the language wants it.
                    p.press('tvsheet', { 'data-act': 'tvsheet' });
                    p.settle(function () {
                        has(p.html('sheet'), spanish ? 'Actualizar a v1.1.0' : 'Update to v1.1.0', what + ', a text with a value');
                        p.key(10009);
                        p.settle(function () {
                            p.key(10009);
                            p.settle(function () {
                                p.press('tabInstall'); p.type('moonfin');
                                p.settle(function () {
                                    has(p.html('page'), spanish ? '<h1>Buscar</h1>' : '<h1>Search</h1>', what + ', the search');
                                    has(p.html('page'), 'data-app="p:moonfin"', what + ', the app keeps its key');
                                    eq(p.installs.length + p.uninstalls.length, 0, what + ', nothing installed or removed');
                                    done(p.html('page'));
                                });
                            });
                        });
                    });
                });
            });
        });
    });
}

var tests = [], english = null;
function test(name, fn) { tests.push([name, fn]); }

test('English: nothing is asked, nothing is kept', function (done) {
    var p = page(opts({ language: 'en-US' }));
    walk(p, false, 'en-US', function (html) {
        english = html;
        eq(langAsks(p).length, 0, 'asked for a language file');
        eq(p.stored('a2s.lang'), null, 'kept texts');
        done();
    });
});
test('Spanish, as es-ES and as es_MX: the texts of lang/es.json, kept for the next start', function (done) {
    var p = page(opts({ language: 'es-ES' }));
    walk(p, true, 'es-ES', function () {
        eq(langAsks(p)[0], '/lang/es', 'the file asked for');
        eq(p.stored('a2s.lang').stamp, 'bundled:1', 'the kept texts');
        walk(page(opts({ language: 'es_MX' })), true, 'es_MX', function () { done(); });
    });
});
test('a language without a file, and no language at all: the page as in English', function (done) {
    var p = page(opts({ language: 'fr-FR' }));
    walk(p, false, 'fr-FR', function (html) {
        eq(html, english, 'the page in French');
        eq(langAsks(p)[0], '/lang/fr', 'the file asked for');
        walk(page(opts({})), false, 'no language', function (html2) { eq(html2, english, 'the page without a language'); done(); });
    });
});
test('the TV\u2019s own language wins over the browser\u2019s', function (done) {
    walk(page(opts({ language: 'en-US', locale: 'es_ES' })), true, 'LOCALE es_ES', function () {
        var p = page(opts({ language: 'es-ES', locale: 'en_GB' }));
        walk(p, false, 'LOCALE en_GB', function (html) { eq(html, english, 'the page'); eq(langAsks(p).length, 0, 'asked for a language file'); done(); });
    });
});
test('the kept texts show before the service answers, and when it does not know the question', function (done) {
    var kept = { 'a2s.lang': { language: 'es', stamp: 'x', texts: { Store: 'Tienda', Starting: 'Iniciando', Ready: 'Lista' } } };
    var p = page(opts({ language: 'es', storage: kept, lang: function () { return { ok: false, error: 'not found' }; } }));
    eq(p.el('navStoreLabel').textContent, 'Tienda', 'the header at once');
    eq(p.el('stateText').textContent, 'Iniciando', 'the state at once');
    p.settle(function () {
        eq(p.el('stateText').textContent, 'Lista', 'the state once the store is up');
        // Kept for another language than the TV is in now: not used.
        var q = page(opts({ language: 'de', storage: kept }));
        eq(q.el('stateText').textContent, 'Starting', 'texts kept for another language');
        done();
    });
});
test('a newer file shows without a restart; what is no text is dropped; an unknown key stays English', function (done) {
    var n = 0;
    var p = page(opts({ language: 'es', lang: function () {
        n++;
        return n === 1 ? { ok: true, language: 'es', texts: { Ready: 'Lista', Store: '<b>Tienda</b>', Settings: 7 }, stamp: 'bundled:1', checking: true }
            : { ok: true, language: 'es', texts: { Ready: 'Preparada', Store: 'Tienda' }, stamp: 'published:2', checking: false };
    } }));
    p.settle(function () {
        if (n !== 2) fail('the page asked ' + n + ' times, expected once more after "checking"');
        p.tick(function () {
            eq(p.el('stateText').textContent, 'Preparada', 'the newer text');
            eq(p.el('navStoreLabel').textContent, 'Tienda', 'the header');
            eq(p.stored('a2s.lang').stamp, 'published:2', 'the kept texts');
            done();
        });
    });
});
test('markup in a text never reaches the page', function (done) {
    var p = page(opts({ language: 'es', lang: function () { return { ok: true, language: 'es', texts: { Ready: 'Lista', Store: '<b>Tienda</b>', Settings: 7, Updates: 'A & B' }, stamp: 's', checking: false }; } }));
    p.settle(function () {
        eq(p.el('navStoreLabel').textContent, 'Store', 'a text with a tag');
        p.press('tabTv');
        p.settle(function () { has(p.html('page'), 'A &amp; B', 'an ampersand is escaped'); done(); });
    });
});

(function next(i) {
    if (i === tests.length) { console.log('localization: ' + tests.length + ' tests passed'); return; }
    tests[i][1](function () { console.log('ok   ' + tests[i][0]); next(i + 1); });
})(0);
