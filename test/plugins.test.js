/* Plugins (#206): the file's checks (service/plugins.js) and the real service around them. A local
 * HTTPS server stands in for the catalog and for two makers' addresses (A2S_RESOLVE).
 *   - a file is turned into the fixed fields, and one that is not a plugin says why;
 *   - the catalog's plugins are on until turned off, and the switch holds over a restart;
 *   - one sent by address waits for the screen, is added only with the page's token, is off unless
 *     the screen says on, and can be removed; one from the catalog cannot be removed, nor added again;
 *   - its script comes with it only while it is on;
 *   - a plugin whose file does not come, is no plugin, or is another plugin than the list says,
 *     is listed with why and without its fields. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), https = require('https'), cp = require('child_process'), crypto = require('crypto');
var Buf = require('../tizen-app/service/compat.js');
var plugins = require('../tizen-app/service/plugins.js');

var WEB = 26194, SDB = 26193, F = path.join(__dirname, 'fixtures'), R = path.join(F, 'repositories');
var child = null, err = '', web = null;
var WD = setTimeout(function () { fail('watchdog (90 s)' + (err ? '\n' + err : '')); }, 90000);
function stop() { clearTimeout(WD); if (child) child.kill(); if (web) try { web.close(); } catch (e) {} }
function fail(m) { stop(); console.error('FAIL: ' + m); process.exit(1); }
function pem(f) { return fs.readFileSync(path.join(F, f), 'utf8'); }
var KEY = fs.readFileSync(path.join(R, 'keys', 'test.key.pem'), 'utf8');
var dir = path.join(os.tmpdir(), 'a2s-plugins-' + process.pid + '-' + Date.now()); fs.mkdirSync(dir);
var FORGE = fs.readFileSync(path.join(F, 'plugins', 'tizenforge.json'), 'utf8');

// ---- the file's checks ----------------------------------------------------------------------------
(function unit() {
    // The template makers start from (docs/plugin-template) is a plugin as it stands, and its
    // sample script is code this TV's engine reads.
    var T = path.join(__dirname, '..', 'docs', 'plugin-template');
    var tpl = plugins.check(fs.readFileSync(path.join(T, 'plugin.json'), 'utf8'), 'https://maker.test/plugin.json');
    if (tpl.id !== 'my-space' || tpl.category !== 'my-category' || tpl.script !== '') fail('the template: ' + JSON.stringify(tpl));
    new Function('TVStore', 'document', fs.readFileSync(path.join(T, 'plugin.js'), 'utf8'));
    var p = plugins.check(FORGE, 'https://maker.test/tizenforge.json');
    if (p.id !== 'tizenforge' || p.name !== 'TizenForge' || p.category !== 'tizenforge' || p.mark !== 'TF' || p.colors.accent !== '#FF753A' || p.colors.body !== '#C3C8D1'
        || p.runtime.packageId !== 'io.github.tizenforge.atl' || p.script !== '' || p.view !== null || p.domain !== 'maker.test') fail('the TizenForge file: ' + JSON.stringify(p));
    function no(change, why) {
        var o = JSON.parse(FORGE); change(o);
        try { plugins.check(typeof o === 'string' ? o : JSON.stringify(o), 'https://maker.test/x.json'); } catch (e) { if (e.code !== 'BAD_PLUGIN' || e.message.indexOf(why) < 0) fail('refused in other words: ' + e.message + ' (wanted: ' + why + ')'); return; }
        fail('taken although: ' + why);
    }
    no(function (o) { o.id = 'Tizen Forge'; }, 'id must be');
    no(function (o) { delete o.name; }, 'no name');
    no(function (o) { o.category = '../x'; }, 'no catalog category');
    no(function (o) { o.colors.accent = 'red;} body{display:none'; }, 'colour "accent"');
    no(function (o) { o.colors.ground = '#12345'; }, 'colour "ground"');
    no(function (o) { o.script = 'http://maker.test/p.js'; }, 'script must be an https address');
    no(function (o) { o.script = 'javascript:alert(1)'; }, 'script must be an https address');
    no(function (o) { o.schemaVersion = 2; }, 'format version 2');
    no(function (o) { delete o.schemaVersion; }, 'no schemaVersion');
    no(function (o) { o.runtime = { name: 'x' }; }, 'runtime names no package id');
    try { plugins.check('[1]', 'https://x.test/a'); fail('an array was taken'); } catch (e) { if (e.message.indexOf('not an object') < 0) fail(e.message); }
    try { plugins.check(new Array(plugins.MAX_FILE + 2).join('x'), 'https://x.test/a'); fail('a huge file was taken'); } catch (e) { if (e.message.indexOf('larger than') < 0) fail(e.message); }
    // Texts have an end and no control characters; colours left out are the store's; a script gets a view.
    var o = JSON.parse(FORGE); o.name = new Array(200).join('n'); o.tagline = 'a\u0000b\nc'; delete o.colors; o.mark = 'ABCDE'; o.script = 'https://maker.test/p.js'; o.view = { height: 9000 };
    p = plugins.check(JSON.stringify(o), 'https://maker.test/x.json');
    if (p.name.length !== 40 || p.tagline !== 'a b c' || p.mark !== 'ABC' || p.colors.ground !== plugins.DEFAULT_COLORS.ground || p.script !== 'https://maker.test/p.js' || p.view.height !== 420) fail('limits: ' + JSON.stringify(p));
    var l = plugins.listed({ providers: [{ catalog: { plugins: [{ id: 'a1', url: 'https://x.test/a.json' }, { id: 'a1', url: 'https://x.test/twice.json' }, { id: 'B', url: 'https://x.test/b.json' }, { id: 'cc', url: 'http://x.test/c.json' }, null] } }, { catalog: {} }, null] });
    if (JSON.stringify(l) !== JSON.stringify([{ id: 'a1', url: 'https://x.test/a.json' }])) fail('listed: ' + JSON.stringify(l));
    // In a backup: the added ones and the catalog's switches, and nothing that says an added one was on.
    var backup = require('../tizen-app/service/backup.js');
    var made = backup.make({ plugins: { added: [{ id: 'retro', url: 'https://other.test/retro.json' }, { id: 'BAD', url: 'https://x.test/a' }, { id: 'plain', url: 'http://x.test/a' }], off: { tizenforge: true, 'NOT AN ID': true }, on: { retro: true } } }, { secrets: false });
    var back = backup.parse(JSON.stringify(made));
    if (!back.backup || JSON.stringify(back.backup.service.plugins) !== JSON.stringify({ added: [{ id: 'retro', url: 'https://other.test/retro.json' }], off: { tizenforge: true } })) fail('the plugins in a backup: ' + JSON.stringify(back.backup ? back.backup.service.plugins : back));
})();

// ---- what the web serves --------------------------------------------------------------------------------
function sign(obj) { var json = JSON.stringify(obj, null, 2) + '\n'; return Buf.from(crypto.createSign('RSA-SHA256').update(Buf.from(json, 'utf8')).sign(KEY, 'base64') + '\n' + json, 'utf8'); }
function variant(change) { var o = JSON.parse(FORGE); change(o); return Buf.from(JSON.stringify(o), 'utf8'); }
var OFFICIAL = sign({ schemaVersion: 1, generatedAt: new Date(Date.now() - 60000).toISOString().replace(/\.\d+Z$/, 'Z'), providers: [{ id: 'tizen-community', ok: true,
    catalog: { apps: [], plugins: [{ id: 'tizenforge', url: 'https://maker.test/tizenforge.json' }, { id: 'gone', url: 'https://maker.test/gone.json' }, { id: 'liar', url: 'https://maker.test/liar.json' }, { id: 'broken', url: 'https://maker.test/broken.json' }] },
    releases: [] }] });
var SCRIPT = 'TVStore.on("init", function (m) { document.body.textContent = m.plugin.name; });';
var served = {
    'official.test/resolved.json.signed': OFFICIAL,
    'maker.test/tizenforge.json': Buf.from(FORGE, 'utf8'),
    'maker.test/liar.json': variant(function (o) { o.id = 'other'; }),
    'maker.test/broken.json': Buf.from('{ not json', 'utf8'),
    'other.test/retro.json': variant(function (o) { o.id = 'retro'; o.name = 'Retro shelf'; o.category = 'retro'; o.script = 'https://other.test/retro.js'; delete o.runtime; }),
    'other.test/retro.js': Buf.from(SCRIPT, 'utf8'),
    'other.test/copy.json': Buf.from(FORGE, 'utf8')
};

function start(cb) {
    var hosts = ['official.test', 'maker.test', 'other.test'].map(function (h) { return h + '=127.0.0.1:' + WEB; }).join(',');
    child = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], { env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH, A2S_SDB_PORT: String(SDB),
        A2S_CATALOG_URL: 'https://official.test/resolved.json.signed', A2S_CATALOG_KEY: path.join(R, 'keys', 'test.pub.pem'), A2S_RESOLVE: hosts }, stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', function (d) { err += d; });
    var tries = 0;
    (function waitUp() {
        call('GET', '/ping', null, function (e, code) {
            if (e || code !== 200) { if (++tries > 100) fail('the service never answered /ping' + (err ? '\n' + err : '')); return setTimeout(waitUp, 100); }
            cb();
        });
    })();
}
function call(method, p, data, cb, from) {
    if (data && typeof data !== 'string') data = JSON.stringify(data);
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, headers: data ? { 'Content-Length': Buf.from(data, 'utf8').length, 'Content-Type': 'application/json' } : {} }, function (res) {
        var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j, b); });
    });
    req.on('error', function (e) { cb(e); });
    if (data) req.write(data);
    req.end();
}
function token() { return fs.readFileSync(path.join(dir, '.a2s-upload-token'), 'utf8').trim(); }
function list(cb, fresh) { call('GET', '/plugins' + (fresh ? '?fresh=1' : ''), null, function (e, code, j) { if (e || !j || !j.ok) fail('/plugins: ' + JSON.stringify(j)); var by = {}; j.plugins.forEach(function (x) { by[x.id] = x; }); cb(by, j.plugins); }); }
function post(route, b, cb) { call('POST', route, b, function (e, code, j) { if (e) fail(route + ': ' + e.message); cb(j || {}, code); }); }

var steps = [], said = [];
function step(what, fn) { steps.push({ what: what, fn: fn }); }
function next() { var s = steps.shift(); if (!s) return done(); said.push(s.what); s.fn(next); }

step('the catalog\'s plugins, on by default', function (go) {
    list(function (by, all) {
        if (all.length !== 4 || all[0].id !== 'tizenforge') fail('the four the catalog lists, in its order: ' + JSON.stringify(all.map(function (x) { return x.id; })));
        var t = by.tizenforge;
        if (t.from !== 'catalog' || t.on !== true || !t.plugin || t.plugin.name !== 'TizenForge' || t.hasScript || t.script !== null || t.error || t.domain !== 'maker.test') fail('TizenForge: ' + JSON.stringify(t));
        if (by.gone.plugin || !/HTTP 404/.test(by.gone.error)) fail('a file that does not come: ' + JSON.stringify(by.gone));
        if (by.liar.plugin || by.liar.error.indexOf('is the plugin "other", not "liar"') < 0) fail('another plugin under that address: ' + JSON.stringify(by.liar));
        if (by.broken.plugin || by.broken.error.indexOf('not JSON') < 0) fail('a file that is no plugin: ' + JSON.stringify(by.broken));
        go();
    });
});
step('off and on need the token, and hold', function (go) {
    post('/plugins/enable', { id: 'tizenforge', enabled: false }, function (j, code) {
        if (code !== 403 || j.code !== 'NO_TOKEN') fail('a switch without the token: ' + code + ' ' + JSON.stringify(j));
        post('/plugins/enable', { id: 'tizenforge', enabled: false, token: token() }, function (j) {
            var t = j.ok && j.plugins.filter(function (x) { return x.id === 'tizenforge'; })[0];
            if (!t || t.on !== false || !t.plugin) fail('turned off: ' + JSON.stringify(j));
            if (JSON.parse(fs.readFileSync(path.join(dir, '.a2s-plugins.json'), 'utf8')).off.tizenforge !== true) fail('the switch is not kept');
            post('/plugins/remove', { id: 'tizenforge', token: token() }, function (j) {
                if (j.ok || j.code !== 'PLUGIN_LISTED') fail('a plugin of the catalog was removed: ' + JSON.stringify(j));
                go();
            });
        });
    });
});
step('by address: the phone page, the question, the token', function (go) {
    call('GET', '/plugins/new', null, function (e, code, j, text) {
        if (code !== 200 || text.indexOf('Add a plugin to this TV') < 0) fail('the phone page: ' + code);
        post('/plugins/new', { url: 'http://other.test/retro.json' }, function (j) {
            if (j.ok) fail('an http address was taken');
            post('/plugins/new', { url: 'https://other.test/retro.json' }, function (j) {
                if (!j.ok) fail('the address was not taken: ' + JSON.stringify(j));
                call('GET', '/uploads', null, function (e, code, u) {
                    if (u.pluginOffers !== 1) fail('the tick does not say an address waits: ' + JSON.stringify(u));
                    post('/plugins/offers', {}, function (j, code) {
                        if (code !== 403) fail('the offers were given without the token');
                        post('/plugins/offers', { token: token() }, function (j) {
                            if (!j.ok || JSON.stringify(j.offers) !== '["https://other.test/retro.json"]') fail('the offers: ' + JSON.stringify(j));
                            post('/plugins/check', { url: 'https://other.test/retro.json' }, function (j) {
                                if (!j.ok || j.check.plugin.id !== 'retro' || !j.check.hasScript || j.check.listed || j.check.known) fail('the check: ' + JSON.stringify(j));
                                list(function (by, all) { if (all.length !== 4) fail('a check added the plugin'); go(); });
                            });
                        });
                    });
                });
            });
        });
    });
});
step('added: off, then on with its script, then removed', function (go) {
    post('/plugins/add', { url: 'https://other.test/retro.json' }, function (j, code) {
        if (code !== 403) fail('added without the token');
        post('/plugins/add', { url: 'https://other.test/copy.json', token: token() }, function (j) {
            if (j.ok || j.code !== 'PLUGIN_LISTED') fail('a copy of a catalog plugin was added by address: ' + JSON.stringify(j));
            post('/plugins/add', { url: 'https://other.test/retro.json', token: token() }, function (j) {
                var r = j.ok && j.plugins.filter(function (x) { return x.id === 'retro'; })[0];
                if (!r || r.from !== 'user' || r.on !== false || r.script !== null || !r.hasScript) fail('added, and off: ' + JSON.stringify(j));
                post('/plugins/enable', { id: 'retro', enabled: true, token: token() }, function (j) {
                    r = j.ok && j.plugins.filter(function (x) { return x.id === 'retro'; })[0];
                    if (!r || r.on !== true || r.script !== SCRIPT || r.plugin.view.height !== 240) fail('on, with its script: ' + JSON.stringify(r));
                    go();
                });
            });
        });
    });
});
step('a restart keeps the switches and the added one', function (go) {
    child.kill(); child = null;
    setTimeout(function () {
        start(function () {
            list(function (by, all) {
                if (all.length !== 5 || by.tizenforge.on !== false || !by.retro || by.retro.on !== true || by.retro.from !== 'user') fail('after a restart: ' + JSON.stringify(all.map(function (x) { return [x.id, x.on, x.from]; })));
                post('/plugins/enable', { id: 'tizenforge', enabled: true, token: token() }, function (j) {
                    if (!j.ok || !j.plugins[0].on) fail('turned on again: ' + JSON.stringify(j));
                    post('/plugins/remove', { id: 'retro', token: token() }, function (j) {
                        if (!j.ok || j.plugins.length !== 4) fail('removed: ' + JSON.stringify(j));
                        go();
                    });
                });
            });
        });
    }, 300);
});

function done() {
    stop();
    console.log('PASS: ' + said.join('; '));
    process.exit(0);
}
web = https.createServer({ key: pem('author.key'), cert: pem('author.crt') }, function (req, res) {
    var body = served[String(req.headers.host || '').replace(/:\d+$/, '') + req.url];
    if (!body) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Length': body.length }); res.end(body);
}).listen(WEB, '127.0.0.1', function () { start(function () { next(); }); });
