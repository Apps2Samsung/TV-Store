/* A TV and a TV-Store service for the page to stand on, in a desktop browser: the layout test
 * (test/layout.test.js) loads this before the page's own script. What the scene says (scenes.js)
 * decides what the TV has and what the service answers. Not a test itself.
 *
 * The language is the one in window.LAYOUT_TEXTS ({ language, texts }, written by the test): it is
 * put where the page keeps its texts, and the stand-in service answers with the same ones.
 */
(function () {
    'use strict';
    var params = {};
    window.location.search.slice(1).split('&').forEach(function (p) { var i = p.indexOf('='); if (i > 0) params[p.slice(0, i)] = decodeURIComponent(p.slice(i + 1)); });
    var name = params.scene || 'store', scene = window.LAYOUT_SCENES[name];
    if (!scene) { document.title = 'no scene ' + name; return; }
    var cfg = scene.cfg, fix = window.LAYOUT_FIXTURE, lang = window.LAYOUT_TEXTS || { language: '', texts: {} };
    window.LAYOUT = { name: name, scene: scene, params: params };

    // ---- what the page remembers ----------------------------------------------------------------
    var ls = window.localStorage;
    ls.clear();
    ls.setItem('a2s.store.settings', JSON.stringify(cfg.settings || {}));
    if (lang.language) ls.setItem('a2s.lang', JSON.stringify({ language: lang.language, texts: lang.texts, stamp: 'layout' }));
    if (cfg.pins) ls.setItem('a2s.tvstore.pins', JSON.stringify([{ key: 'p:jellyfin-tizen-builds', file: 'Jellyfin-10.10.z.wgt' }, { key: 'p:moonfin', file: 'Moonfin.wgt' }]));
    // TV-Store installed these itself, so their pages say nothing about a phone or PC.
    ls.setItem('a2s.tvstore.variants', JSON.stringify({ JellyPkg00: 'Jellyfin-10.10.z.wgt', MoonPkg001: 'Moonfin.wgt', Comm14Pkg0: 'TizenTube.wgt', A2STVStore: 'TV-Store.wgt' }));
    try { Object.defineProperty(window.navigator, 'language', { get: function () { return lang.language || 'en-US'; } }); } catch (e) {}

    // ---- the TV ---------------------------------------------------------------------------------
    var onTv = {};
    Object.keys(cfg.installed || {}).forEach(function (k) { onTv[k] = cfg.installed[k]; });
    window.tizen = {
        application: {
            getCurrentApplication: function () { return { appInfo: { id: 'A2STVStore.Store', packageId: 'A2STVStore', version: '0.3.85' }, getRequestedAppControl: function () { return null; } }; },
            getAppsInfo: function (ok) { ok(Object.keys(onTv).map(function (p) { return { packageId: p, id: p === 'A2STVStore' ? 'A2STVStore.Store' : p + '.App', version: onTv[p], name: p, iconPath: '' }; })); },
            launch: function (id, ok) { if (ok) ok(); }, launchAppControl: function (c, id, ok) { if (ok) ok(); }
        },
        ApplicationControl: function () {},
        systeminfo: {
            getCapability: function () { return cfg.tizen || '6.5'; },
            getPropertyValue: function (what, ok) {
                if (what === 'BUILD') ok({ model: 'QE55Q80TATXXC' });
                else if (what === 'ETHERNET_NETWORK') ok({ ipAddress: '192.168.1.50' });
                else if (what === 'NETWORK') ok({ networkType: 'ETHERNET' });
            },
            getTotalMemory: function () { return 0; }
        },
        filesystem: {
            resolve: function (n, ok) { ok({ resolve: function () { return { readAsText: function (got) { got('token'); } }; } }); },
            listStorages: function (ok) { ok([]); }
        },
        tvinputdevice: { registerKey: function () {}, registerKeyBatch: function () {} }
    };

    // ---- the service ----------------------------------------------------------------------------
    function stamp(ms) { return new Date(ms).toISOString(); }
    function ping() {
        if (cfg.armed === false) return { ok: true, certReady: false, ownIp: '192.168.1.50', node: '10.16.3', browser: { enabled: false }, sourceOf: {}, remembered: {}, userSettings: {} };
        var p = { ok: true, certReady: true, certCount: 2, certificates: fix.ARMED.certificates, ownIp: '192.168.1.50', otherIps: [], node: '10.16.3',
                  browser: { enabled: !!cfg.browser, url: cfg.browser ? 'http://192.168.1.50:8077/' : '' }, sourceOf: {}, remembered: {}, userSettings: {}, duid: 'DUIDDUIDDUID' };
        if (cfg.sources) { var s = fix.source(), c = {}; Object.keys(s).forEach(function (k) { if (k !== 'manifest') c[k] = s[k]; }); p.sources = [c]; }
        if (cfg.relay) p.relay = { enabled: true, listening: true, port: 26101, allow: ['192.168.1.20'], seen: [{ ip: '192.168.1.20', at: Date.now() - 60000, via: 'head' }, { ip: '192.168.1.31', at: Date.now() - 30000, via: 'browser', refused: true }] };
        if (cfg.installer) p.installer = { mode: 'auto', wascmd: { available: true, path: '/usr/bin/wascmd' } };
        if (cfg.usb) p.usb = { enabled: true };
        if (cfg.selfFailed) p.selfUpdate = { from: '0.3.85', to: '0.4.0', lines: ['2027-01-01T10:00:00.000Z install: the TV closed TV-Store before it answered'] };
        return p;
    }
    var installAsked = 0;
    function logs() {
        if (!installAsked) return [];
        var l = [stamp(installAsked + 100) + ' install: downloaded 4404019 bytes', stamp(installAsked + 200) + ' install: signed with Living room laptop'];
        if (cfg.install === 'hang-usb') l.push(stamp(Date.now()) + ' install: waiting for the app to show up in the TV\'s list, up to 300 s');
        return l;
    }
    function answer(method, path, body) {
        var p = path.replace(/\?.*$/, '');
        if (p === '/ping') return ping();
        if (p === '/langs') return { ok: true, languages: [{ code: 'es', name: 'Espa\u00f1ol' }] };
        if (p.indexOf('/lang/') === 0) return { ok: true, language: p.slice(6), texts: p.slice(6) === lang.language ? lang.texts : {}, stamp: 'layout', from: 'bundled', checking: false };
        if (p === '/catalog') return fix.catalog(cfg);
        if (p === '/sources/catalog') return { ok: true, sources: cfg.sources ? [fix.source()] : [] };
        if (p === '/sources/check') return { ok: true, source: { name: 'Indie Apps', description: 'Apps from an independent maker, signed with their own key.', maintainer: 'Sam Maker', domain: 'indie.example', apps: 3, generatedAt: new Date().toISOString(), fingerprint: new Array(33).join('ab') } };
        if (p === '/pkgids') return { ok: true, ids: {}, removed: {} };
        if (p === '/plugins') return { ok: true, plugins: cfg.plugins ? [fix.plugin(true)] : [] };
        if (p === '/storages') return { ok: true, usb: cfg.usb ? [{ path: '/opt/media/USBDriveA1', label: 'SanDisk Ultra, 12.4 GB free' }] : [] };
        if (p === '/tvapps') return cfg.tvApps ? { ok: true, apps: cfg.tvApps } : { ok: false, error: 'the developer connection did not answer (sdbd: connection refused)' };
        if (p === '/logs') return { ok: true, logs: logs() };
        if (p === '/backup/offer') return { ok: true, code: '4821', until: stamp(Date.now() + 600000), url: 'http://192.168.1.50:8077/backup' };
        if (p === '/store/state') return { ok: true, requests: [] };
        if (p === '/uploads') return { ok: true, pending: cfg.upload ? { id: 'up1', name: 'MyOwnApp.wgt', from: '192.168.1.20', size: 5242880, sha256: new Array(65).join('d'), ids: { packageId: 'MyOwnPkg01', appId: 'MyOwnPkg01.App', version: '1.2.0', name: 'My Own App', requiredVersion: '5.0', partner: true } } : null };
        if (p === '/install') {
            if (cfg.install === 'fail') return { ok: false, error: 'The TV refused the package: [118, -12] the signature of the package does not fit this TV.' };
            if (cfg.install === 'taken') return { ok: false, code: 'PACKAGE_ID_TAKEN', error: 'Another app on this TV, Sideloaded Thing, uses the package id of Plexus. Installing Plexus replaces it.' };
            if (cfg.install === 'cert') return { ok: false, code: 'CERT_MISMATCH', error: 'Plexus is on this TV with another certificate. The TV only takes an update signed with the same one.' };
            onTv[body.packageId] = body.version || '1.0.0';
            return { ok: true, result: { packageId: body.packageId, appId: body.appId, certificate: 'Living room laptop', level: 'public' } };
        }
        return { ok: true };
    }
    function XHR() { this.readyState = 0; this.status = 0; this.responseText = ''; }
    XHR.prototype.open = function (m, url) { this.m = m; this.p = url.replace(/^https?:\/\/[^\/]+/, ''); };
    XHR.prototype.setRequestHeader = function () {};
    XHR.prototype.send = function (body) {
        var r = this;
        if (r.p === '/install') { installAsked = Date.now(); if (/^hang/.test(cfg.install || '')) return; }
        setTimeout(function () {
            var said = cfg.down ? null : answer(r.m, r.p, body ? JSON.parse(body) : null);
            r.responseText = said ? JSON.stringify(said) : '';
            r.status = said ? 200 : 0; r.readyState = 4;
            if (r.onreadystatechange) r.onreadystatechange();
        }, r.p === '/install' ? 1500 : 5);
    };
    window.XMLHttpRequest = XHR;
})();
