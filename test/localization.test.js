/* Locale selection and rendering against the real TV page; no TV or live backend. */
'use strict';
var assert = require('assert');
var page = require('./page-harness').page;
var catalog = { schemaVersion: 1, providers: [{ id: 'moonfin', ok: true, url: 'https://api.github.com/repos/x/moonfin/releases', releases: [{ assets: [{ name: 'Moonfin.wgt', browser_download_url: 'https://dl.test/Moonfin.wgt', digest: 'sha256:' + new Array(65).join('a'), package_id: 'MoonPkg001', app_id: 'MoonPkg001.App', package_version: '1.1.0' }] }] }] };
function opts(language) {
    return { language: language, catalog: catalog, installed: { A2STVStore: '0.0.0', MoonPkg001: '1.0.0' }, tvApps: [{ id: 'MoonPkg001.App', title: 'Moonfin', version: '1.0.0', size: 3000, removable: true }] };
}
function settle(p) { return new Promise(function (resolve) { p.settle(resolve); }); }
async function check(language, spanish) {
    var p = page(opts(language)); await settle(p);
    assert.strictEqual(p.el('stateText').textContent, spanish ? 'Lista' : 'Ready');
    if (spanish) {
        assert.strictEqual(p.el('navStoreLabel').textContent, 'Tienda');
        assert.strictEqual(p.el('navTvLabel').textContent, 'En la TV');
        assert.strictEqual(p.el('search').attrs.placeholder, 'Buscar aplicaciones');
    }
    p.press('gear'); await settle(p);
    assert(p.html('sheet').includes(spanish ? 'Ajustes' : 'Settings'));
    assert(p.html('sheet').includes(spanish ? 'Mostrar versiones beta' : 'Show beta versions'));
    assert(p.html('sheet').includes('data-opt="showBeta"'));
    p.key(10009); await settle(p);
    p.press('tabTv'); await settle(p);
    assert(p.html('page').includes('Moonfin'));
    assert(p.html('page').includes('data-act="updall"'));
    assert(p.html('page').includes(spanish ? 'Actualizaciones' : 'Updates'));
    p.key(10009); await settle(p);
    p.press('tabInstall'); p.type('moonfin'); await settle(p);
    assert(p.html('page').includes(spanish ? '<h1>Buscar</h1>' : '<h1>Search</h1>'));
    assert(p.html('page').includes('data-app="p:moonfin"'));
    assert.strictEqual(p.installs.length, 0);
    assert.strictEqual(p.uninstalls.length, 0);
    return p.html('page');
}
(async function () {
    await check('es-ES', true);
    await check('es_MX', true);
    var en = await check('en-US', false);
    assert.strictEqual(await check('fr-FR', false), en);
    assert.strictEqual(await check(undefined, false), en);
    console.log('PASS: Spanish locales, English and unsupported/missing fallback, navigation IDs, no install/uninstall.');
})().catch(function (e) { console.error(e); process.exitCode = 1; });
