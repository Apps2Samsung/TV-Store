/* Plugins in the store (#206), against the real page script (see page-harness.js). The plugin is
 * TizenForge's own file (fixtures/plugins/tizenforge.json), as the service hands it over:
 *   - on: its apps are not a category among the others; they stand behind one card in the Hubs row,
 *     in the plugin's colours, and OK opens its space (greeting, way back, runtime line); RETURN leaves;
 *   - off: no card, no space, and its apps are gone from the rows and from search;
 *   - no plugin, or one that does not load: its category is a category like any other;
 *   - Settings, Plugins: the rows, the switch with the page's token, and the question before one
 *     that is not from the catalog is turned on;
 *   - one sent by address is shown first and added only on a yes;
 *   - a plugin's script gets a closed frame; only that frame is heard, and it opens no app but its own. */
'use strict';
var fs = require('fs'), path = require('path');
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;
var plugins = require('../tizen-app/service/plugins.js');
var FORGE = plugins.check(fs.readFileSync(path.join(__dirname, 'fixtures', 'plugins', 'tizenforge.json'), 'utf8'), 'https://maker.test/tizenforge.json');
var RETRO_SRC = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'plugins', 'tizenforge.json'), 'utf8'));
RETRO_SRC.id = 'retro'; RETRO_SRC.name = 'Retro shelf'; RETRO_SRC.category = 'media'; RETRO_SRC.script = 'https://other.test/retro.js'; delete RETRO_SRC.runtime;
var RETRO = plugins.check(JSON.stringify(RETRO_SRC), 'https://other.test/retro.json');

function asset(name, pkg) { return { name: name, browser_download_url: 'https://dl.test/' + name, digest: 'sha256:' + new Array(65).join('a'), package_id: pkg, app_id: pkg, package_version: '1.0.0' }; }
function catalog(withForge) {
    var files = [{ file: 'Player.wgt', name: 'Player', category: 'media', pkg: 'PlayerPkg1' }];
    if (withForge) files.push({ file: 'TizenForge-Android-Runtime.tpk', name: 'Android runtime', category: 'tizenforge', pkg: 'io.github.tizenforge.atl' },
                              { file: 'TizenForge-Launcher.tpk', name: 'Launcher', category: 'tizenforge', pkg: 'io.github.tizenforge.launcher' });
    return { schemaVersion: 1, generatedAt: '2026-12-24T10:00:00Z', providers: [{ id: 'tizen-community', ok: true, url: 'https://api.github.com/repos/x/bundle/releases',
        catalog: { categories: { media: 'Media', tizenforge: 'TizenForge', other: 'Other' },
                   apps: files.map(function (f) { return { file: f.file, name: f.name, category: f.category, description: f.name + ' text', repo: 'https://github.com/TizenForge/x' }; }) },
        releases: [{ assets: files.map(function (f) { return asset(f.file, f.pkg); }) }] }] };
}
function entry(def, from, on, script) { return { id: def.id, url: def.url, domain: def.domain, from: from, on: on, plugin: def, script: on && script ? script : null, hasScript: !!def.script, error: null }; }
var PING = { ok: true, certReady: true, certificates: [{ name: 'PC', level: 'public' }], browser: { enabled: true }, sourceOf: {}, remembered: {}, userSettings: {}, ownIp: '192.168.1.9' };
function count(html, what) { return html.split(what).length - 1; }
function make(o) {
    o.sent = [];
    return page({ catalog: catalog(o.forge !== false), plugins: o.plugins, installed: o.installed || { A2STVStore: '0.0.0', 'io.github.tizenforge.atl': '0.2.3' }, storage: o.storage,
        answer: function (m, p, body) { if (p === '/ping') return PING; if (p.indexOf('/plugins/') === 0) { o.sent.push([p, body]); return o.says ? o.says(p, body) : null; } return null; } });
}
var WD = setTimeout(function () { fail('watchdog (20 s)'); }, 20000);

// 1. On: the card, the space, the colours, and the way back.
function on(next) {
    var p = make({ plugins: [entry(FORGE, 'catalog', true)] });
    p.settle(function () {
        var html = p.html('page');
        if (html.indexOf('data-chip="tizenforge"') < 0 || html.indexOf('data-row="hubs"') < 0) fail('the Hubs row has no card for the plugin: ' + html.slice(0, 400));
        if (count(html, 'data-chip="tizenforge"') !== 1) fail('the plugin\'s category shows as a chip or a row too');
        if (html.indexOf('data-row="tizenforge"') >= 0) fail('the plugin\'s apps have a row among the categories');
        if (html.indexOf('class="card f plug plug-tizenforge"') < 0 || html.indexOf('data-k="hub:tizenforge"') < 0) fail('the card is not marked for the plugin');
        if (html.indexOf('Android apps on your TV \u00b7 2 apps') < 0 || html.indexOf('>Experimental<') < 0 || html.indexOf('>TF<') < 0) fail('the card does not carry the plugin\'s words');
        if (html.indexOf('data-chip="media"') < 0 || html.indexOf('data-row="media"') < 0) fail('the other categories are gone');
        if (/\bplug\b/.test(p.el('app').className || '')) fail('the store wears the plugin\'s colours');
        var css = p.el('plugstyle').textContent;
        if (css.indexOf('.app.plug-tizenforge{background:#0D0F13}') < 0 || css.indexOf('.card.plug-tizenforge{background:#0D0F13;box-shadow:inset 0 0 0 2px rgba(255,117,58,0.45)}') < 0
            || css.indexOf('.app.plug-tizenforge .btn.primary{background:#FF591A;color:#FFFFFF}') < 0 || css.indexOf('.app.plug-tizenforge .greet p{color:#C3C8D1}') < 0) fail('the colours are not the plugin\'s: ' + css);

        p.press('', { 'data-chip': 'tizenforge', 'data-k': 'hub:tizenforge' });
        p.settle(function () {
            html = p.html('page');
            if (!/ plug plug-tizenforge$/.test(p.el('app').className)) fail('the space is not marked for its colours: ' + p.el('app').className);
            if (html.indexOf('<h1>TizenForge</h1>') < 0 || /Good (morning|afternoon|evening)/.test(html)) fail('the space shows the store\'s greeting');
            if (html.indexOf('TizenForge is an independent project by the TizenForge contributors') < 0) fail('the space does not say the maker\'s words');
            if (html.indexOf('Back to TV-Store') < 0 || count(html, 'class="chip f') !== 1) fail('the space has no way back, or the store\'s chips');
            if (html.indexOf('Tizen apps by TizenForge</span><span class="n">2</span>') < 0) fail('the heading does not name the list and its count');
            if (html.indexOf('<div class="sect grid lines">') < 0 || count(html, 'data-app="c:') !== 2) fail('the apps do not stand as lines of cards');
            if (html.indexOf('data-app="c:Player"') >= 0) fail('an app of the store stands in the space');
            if (html.indexOf('Android runtime: on this TV, version 0.2.3') < 0) fail('the space does not say the runtime is on the TV');
            if (html.indexOf('plugview') >= 0 || p.frames.length) fail('a plugin without a script got a frame');
            if (p.stored('a2s.store.plugins')[0].id !== 'tizenforge') fail('the list is not kept for the next start');

            p.key(10009);   // RETURN
            p.settle(function () {
                html = p.html('page');
                if (/\bplug\b/.test(p.el('app').className)) fail('RETURN left the colours on');
                if (html.indexOf('data-row="hubs"') < 0 || html.indexOf('class="hero slim"') < 0) fail('RETURN did not go back to the store');
                // The runtime is not on the TV: the plugin's own words for that.
                var q = make({ plugins: [entry(FORGE, 'catalog', true)], installed: { A2STVStore: '0.0.0' } });
                q.settle(function () {
                    q.press('', { 'data-chip': 'tizenforge', 'data-k': 'hub:tizenforge' });
                    q.settle(function () {
                        if (q.html('page').indexOf('Android runtime: not on this TV yet. Android apps need it.') < 0) fail('the space does not say the runtime is missing');
                        next();
                    });
                });
            });
        });
    });
}

// 2. Off: nothing of it in the store. 3. No plugin, or one that does not load: a category like any other.
function off(next) {
    var p = make({ plugins: [entry(FORGE, 'catalog', false)] });
    p.settle(function () {
        var html = p.html('page');
        if (html.indexOf('data-row="hubs"') >= 0 || html.indexOf('tizenforge') >= 0 || html.indexOf('data-app="c:Launcher"') >= 0) fail('a plugin that is off still shows: ' + html.slice(0, 300));
        if (html.indexOf('data-app="c:Player"') < 0) fail('the store lost its own apps');
        if (html.indexOf('<div class="selname">Player</div>') < 0) fail('without a hub the strip does not start on the first app');
        p.type('Launcher');
        p.settle(function () {
            if (p.html('page').indexOf('data-app="c:Launcher"') >= 0) fail('search finds an app of a plugin that is off');
            var q = make({});
            q.settle(function () {
                var html = q.html('page');
                if (html.indexOf('data-row="hubs"') >= 0 || html.indexOf('data-k="chip:tizenforge"') < 0 || html.indexOf('data-row="tizenforge"') < 0) fail('without a plugin its category is not a plain category');
                var broken = { id: 'tizenforge', url: 'https://maker.test/tizenforge.json', domain: 'maker.test', from: 'catalog', on: true, plugin: null, script: null, hasScript: false, error: 'HTTP 404 for https://maker.test/tizenforge.json' };
                // One whose colours would break out of the style sheet is no plugin either.
                var evil = JSON.parse(JSON.stringify(entry(FORGE, 'catalog', true))); evil.plugin.colors.ground = '#000}body{display:none';
                var r = make({ plugins: [broken] }), e = make({ plugins: [evil] });
                r.settle(function () {
                    e.settle(function () {
                        [r, e].forEach(function (x) {
                            var html = x.html('page');
                            if (html.indexOf('data-row="hubs"') >= 0 || html.indexOf('data-k="chip:tizenforge"') < 0) fail('a plugin that does not load changes the store');
                            if ((x.el('plugstyle').textContent || '').indexOf('display:none') >= 0) fail('a colour got out of the style sheet');
                        });
                        var none = make({ forge: false, plugins: [entry(FORGE, 'catalog', true)] });
                        none.settle(function () { if (none.html('page').indexOf('data-row="hubs"') >= 0) fail('a plugin without apps in the catalog has a card'); next(); });
                    });
                });
            });
        });
    });
}

// 4. Settings, Plugins.
function settings(next) {
    var list = [entry(FORGE, 'catalog', true), entry(RETRO, 'user', false)];
    var o = { plugins: list, says: function (p, b) {
        if (p === '/plugins/enable') { list = list.map(function (e) { return e.id === b.id ? entry(e.plugin, e.from, b.enabled, 'SCRIPT') : e; }); return { ok: true, plugins: list }; }
        if (p === '/plugins/remove') { list = list.filter(function (e) { return e.id !== b.id; }); return { ok: true, plugins: list }; }
        return null;
    } };
    var p = make(o);
    p.settle(function () {
        p.press('gear');
        p.settle(function () {
            if (p.html('sheet').indexOf('data-act="plugopen"') < 0 || p.html('sheet').indexOf('1 of 2 on.') < 0) fail('Settings has no Plugins row: ' + p.html('sheet').slice(0, 300));
            p.press('', { 'data-act': 'plugopen', 'data-k': 'plugopen' });
            p.settle(function () {
                var html = p.html('sheet');
                if (html.indexOf('data-plugrow="tizenforge"') < 0 || html.indexOf('data-plugrow="retro"') < 0) fail('the rows: ' + html.slice(0, 400));
                if (html.indexOf('From the catalog') < 0 || html.indexOf('Added by you') < 0 || count(html, 'Runs its own code') !== 1) fail('the rows do not say where each comes from, or which brings code');
                if (html.indexOf('http://192.168.1.9:8077/plugins/new') < 0) fail('no address for adding one by phone');
                if (count(html, 'class="sw on"') !== 1) fail('the switches do not show what is on');
                // The catalog's: off at once, with the token.
                p.press('', { 'data-plugrow': 'tizenforge', 'data-k': 'plugrow:tizenforge' });
                p.press('', { 'data-act': 'plugtoggle', 'data-k': 'plugtoggle' });
                p.settle(function () {
                    var last = o.sent[o.sent.length - 1];
                    if (!last || last[0] !== '/plugins/enable' || last[1].id !== 'tizenforge' || last[1].enabled !== false || last[1].token !== 'token') fail('turning off: ' + JSON.stringify(o.sent));
                    if (p.html('sheet').indexOf('data-act="plugremove"') >= 0) fail('a plugin of the catalog can be removed');
                    p.key(10009); p.key(10009);   // out of the row, out of Plugins
                    p.settle(function () {
                        if (p.html('sheet').indexOf('data-act="plugopen"') < 0) fail('RETURN did not go back to Settings');
                        p.key(10009);
                        p.settle(function () {
                            if (p.html('page').indexOf('tizenforge') >= 0) fail('turned off in Settings, still in the store');
                            // The added one: asked first, and RETURN leaves it off.
                            p.press('gear'); p.press('', { 'data-act': 'plugopen', 'data-k': 'plugopen' });
                            p.settle(function () {
                                p.press('', { 'data-plugrow': 'retro', 'data-k': 'plugrow:retro' });
                                var before = o.sent.length;
                                p.press('', { 'data-act': 'plugtoggle', 'data-k': 'plugtoggle' });
                                p.settle(function () {
                                    html = p.html('sheet');
                                    if (o.sent.length !== before) fail('an added plugin was turned on without the question');
                                    if (html.indexOf('Nobody at TV-Store has looked at it') < 0 || html.indexOf('It brings its own code. That code can') < 0 || html.indexOf('https://other.test/retro.json') < 0) fail('the question: ' + html.slice(0, 500));
                                    if (html.indexOf('data-act="plugaskno" data-default') < 0) fail('"Leave it off" is not where OK lands');
                                    p.key(10009);
                                    p.settle(function () {
                                        if (o.sent.length !== before || p.html('sheet').indexOf('data-plugrow="retro"') < 0) fail('RETURN on the question turned it on, or left the list');
                                        p.press('', { 'data-act': 'plugtoggle', 'data-k': 'plugtoggle' });
                                        p.press('', { 'data-act': 'plugaskyes', 'data-k': 'plugaskyes' });
                                        p.settle(function () {
                                            var last = o.sent[o.sent.length - 1];
                                            if (last[0] !== '/plugins/enable' || last[1].id !== 'retro' || last[1].enabled !== true) fail('the yes: ' + JSON.stringify(last));
                                            p.press('', { 'data-act': 'plugremove', 'data-k': 'plugremove' });
                                            p.settle(function () {
                                                last = o.sent[o.sent.length - 1];
                                                if (last[0] !== '/plugins/remove' || last[1].id !== 'retro' || p.html('sheet').indexOf('data-plugrow="retro"') >= 0) fail('removing: ' + JSON.stringify(last));
                                                next();
                                            });
                                        });
                                    });
                                });
                            });
                        });
                    });
                });
            });
        });
    });
}

// 5. Sent by address: shown, and added only on a yes.
function offered(next) {
    var o = { plugins: [], says: function (p, b) {
        if (p === '/plugins/check') return b.url === 'https://other.test/retro.json' ? { ok: true, check: { plugin: RETRO, hasScript: true, known: false, listed: false, url: b.url } } : { ok: false, error: 'HTTP 404 for ' + b.url };
        if (p === '/plugins/add') return { ok: true, check: { plugin: RETRO }, plugins: [entry(RETRO, 'user', true, 'SCRIPT')] };
        return null;
    } };
    var p = make(o), results = null;
    p.settle(function () {
        p.window.A2SStore.addPlugins([{ url: 'https://other.test/retro.json' }, { url: 'https://other.test/none.json' }]).then(function (r) { results = r; });
        p.settle(function () {
            var html = p.html('sheet');
            if (html.indexOf('Retro shelf') < 0 || html.indexOf('Nobody at TV-Store has looked at it') < 0 || html.indexOf('data-act="plugno" data-default') < 0) fail('the question for a sent plugin: ' + html.slice(0, 400));
            if (o.sent.some(function (s) { return s[0] === '/plugins/add'; })) fail('added before the yes');
            p.press('', { 'data-act': 'plugyes', 'data-k': 'plugyes' });
            p.settle(function () {
                var add = o.sent.filter(function (s) { return s[0] === '/plugins/add'; })[0];
                if (!add || add[1].url !== 'https://other.test/retro.json' || add[1].enable !== true || add[1].token !== 'token') fail('the add: ' + JSON.stringify(o.sent));
                // The second one does not load: said, and closed.
                if (p.html('sheet').indexOf('This plugin cannot be added: HTTP 404') < 0) fail('the one that does not load: ' + p.html('sheet').slice(0, 300));
                p.press('', { 'data-act': 'plugno', 'data-k': 'plugno' });
                p.settle(function () {
                    if (!results || !results.ok || results.results[0].added !== true || results.results[0].id !== 'retro' || results.results[1].added !== false) fail('what the sender hears: ' + JSON.stringify(results));
                    if (p.html('page').indexOf('data-k="hub:retro"') < 0) fail('the added plugin has no card');
                    next();
                });
            });
        });
    });
}

// 6. A script: a closed frame in the space, and what it may ask.
function framed(next) {
    var SCRIPT = 'var a = "</script><script>parent.evil()</scr" + "ipt>";';
    var p = make({ plugins: [entry(RETRO, 'user', true, SCRIPT)] });
    p.settle(function () {
        p.press('', { 'data-chip': 'media', 'data-k': 'hub:retro' });
        p.settle(function () {
            var html = p.html('page');
            if (html.indexOf('id="plugview"') < 0 || html.indexOf('style="height:240px"') < 0) fail('the space has no room for the script: ' + html.slice(0, 400));
            if (p.frames.length !== 1) fail('one frame, not ' + p.frames.length);
            var f = p.frames[0], doc = f.srcdoc, w = f.contentWindow;
            if (f.attrs.sandbox !== 'allow-scripts') fail('the frame is not closed: ' + JSON.stringify(f.attrs));
            if (doc.indexOf("default-src 'none'") < 0 || doc.indexOf('connect-src') >= 0) fail('the frame may reach the network');
            if (doc.indexOf('</script><script>parent.evil()') >= 0 || doc.indexOf('<\\/script><script>parent.evil()') < 0) fail('the script can close its own tag');
            // Not the frame: not heard.
            p.message({ a2s: 1, type: 'ready' }, {});
            if (w.posted.length) fail('a message from elsewhere was answered');
            p.message({ a2s: 1, type: 'ready' }, w);
            var init = w.posted[0];
            if (!init || init.type !== 'init' || init.plugin.id !== 'retro' || init.apps.length !== 1 || init.apps[0].key !== 'c:Player' || JSON.stringify(init).indexOf('certificate') >= 0) fail('init: ' + JSON.stringify(init));
            // The remote goes in with OK, its keys go to the frame, RETURN comes out and stays in the space.
            p.press('', { 'data-act': 'plugview', 'data-k': 'plugview' });
            p.key(39); p.key(13);
            var keys = w.posted.filter(function (m) { return m.type === 'key'; }).map(function (m) { return m.key; });
            if (JSON.stringify(keys) !== '["right","enter"]' || !w.posted.some(function (m) { return m.type === 'focus' && m.on === true; })) fail('the keys: ' + JSON.stringify(w.posted));
            p.key(10009);
            if (!w.posted.some(function (m) { return m.type === 'focus' && m.on === false; }) || !/plug-retro/.test(p.el('app').className)) fail('RETURN inside the frame left the space');
            // It may open its own app's page, no other, and nothing else.
            p.message({ a2s: 1, type: 'open', app: 'c:Nothing' }, w);
            p.message({ a2s: 1, type: 'install', app: 'c:Player' }, w);
            p.settle(function () {
                if (p.html('sheet') || p.installs.length) fail('the frame did more than it may');
                p.message({ a2s: 1, type: 'open', app: 'c:Player' }, w);
                p.settle(function () {
                    if (p.html('sheet').indexOf('Player') < 0 || p.installs.length) fail('the frame could not open its own app\'s page');
                    next();
                });
            });
        });
    });
}

on(function () { off(function () { settings(function () { offered(function () { framed(function () {
    clearTimeout(WD);
    console.log('plugin-hub tests passed');
    process.exit(0);
}); }); }); }); });
