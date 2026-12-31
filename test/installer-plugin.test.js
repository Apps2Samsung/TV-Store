/* An installer on the TV, the second kind of plugin (#215): the real service against the example
 * installer of docs/plugin-template/installer.js (so the example is known to run), then the page.
 *   - what answers on the socket is listed on /ping and is off until the screen turns it on, with
 *     the page's token; off, nothing goes to it;
 *   - one that signs itself gets the package as it was sent, .wgt and .tpk, with no certificate on
 *     this TV; its refusals come back in TV-Store's codes (CERT_MISMATCH and the replace that
 *     follows, the answer on its prompt, the TV's own words in its log);
 *   - the app list and a removal go through it, by package id; TV-Store itself is never removed;
 *   - one that only carries gets the package this TV-Store signed, takes its turn in the "next
 *     certificate" round, and an installer that is gone leaves the install to sdbd as before;
 *   - the hello is checked: an id, a name, install among its methods, levels when it signs;
 *   - the page: armed without certificates, the Partner level from the installer, unattended
 *     updates that wait for one that asks on the TV, and the row and the question under Plugins. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), cp = require('child_process');
var zip = require('../tizen-app/service/zip.js');
var Buf = require('../tizen-app/service/compat.js');
var installerplugin = require('../tizen-app/service/installerplugin.js');
var example = require('../docs/plugin-template/installer.js');
var fake = require('./fake-sdbd.js');
var harness = require('./page-harness.js');

var SDB = 26188, F = path.join(__dirname, 'fixtures');
function pem(n) { return fs.readFileSync(path.join(F, n), 'utf8'); }
var PUB = { name: 'PC - Public', authorKeyPem: pem('author.key'), authorCertPem: pem('author.crt'), distributorKeyPem: pem('public-distributor.key'), distributorCertPem: pem('public-distributor.crt') };
var PAR = { name: 'PC - Partner', authorKeyPem: pem('partner-author.key'), authorCertPem: pem('partner-author.crt'), distributorKeyPem: pem('partner-distributor.key'), distributorCertPem: pem('partner-distributor.crt') };

var dir = path.join(os.tmpdir(), 'a2s-iplug-' + process.pid + '-' + Date.now()); fs.mkdirSync(dir);
var sock = path.join(dir, 'installer.sock');
var wgt = zip.write([
    { name: 'index.html', data: Buf.from('<html></html>') },
    { name: 'config.xml', data: Buf.from('<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" version="1.2.3"><name>ProbeWgt</name><tizen:application id="A2SProbe01.Probe" package="A2SProbe01" required_version="3.0"/></widget>') }
]);
var tpk = zip.write([
    { name: 'bin/probe', data: Buf.from('elf') },
    { name: 'tizen-manifest.xml', data: Buf.from('<manifest xmlns="http://tizen.org/ns/packages" package="org.example.probe" version="2.0.0" api-version="5.5"><label>ProbeTpk</label><ui-application appid="org.example.probe"/></manifest>') }
]);

var child = null, stderr = '', server = null, sdbd = null;
function stopService() { if (child) { try { child.kill(); } catch (e) {} child = null; } }
function stopInstaller() { if (server) { try { server.close(); } catch (e) {} server = null; } try { fs.unlinkSync(sock); } catch (e) {} }
function stop() { clearTimeout(WD); stopService(); stopInstaller(); if (sdbd) { try { sdbd.server.close(); } catch (e) {} sdbd = null; } }
function fail(m) { stop(); console.error('FAIL: ' + m + (stderr ? '\n' + stderr : '')); process.exit(1); }
var WD = setTimeout(function () { fail('watchdog (60 s)'); }, 60000);
process.on('exit', stop);

// ---- the installer: the example's protocol half, with answers a test can steer --------------------
var seen = [], nextInstall = null, onTv;
function installer(hello) {
    var h = {}; Object.keys(example.installer.hello).forEach(function (k) { h[k] = example.installer.hello[k]; });
    Object.keys(hello).forEach(function (k) { h[k] = hello[k]; });
    return {
        hello: h,
        install: function (q, done) {
            seen.push(q);
            q.fileThere = fs.existsSync(q.path);
            q.names = q.fileThere ? zip.readEntries(fs.readFileSync(q.path)).map(function (e) { return e.name; }) : [];
            if (nextInstall) { var f = nextInstall; nextInstall = null; return f(q, done); }
            onTv.push({ app: q.app, package: q.package, name: q.name, version: q.version, type: q.type, removable: true });
            done(null, { package: q.package, version: q.version, signed: !q.signed, log: 'install completed' });
        },
        uninstall: function (q, done) {
            seen.push(q);
            var hit = onTv.filter(function (a) { return a.package === q.package; })[0];
            if (!hit) return done(example.refuse('NOT_INSTALLED', q.package + ' is not on this TV'));
            if (!hit.removable) return done(example.refuse('TV_OWN_APP', 'only apps you installed can be removed'));
            onTv.splice(onTv.indexOf(hit), 1);
            done(null, { log: 'uninstall completed' });
        },
        list: function (q, done) { seen.push(q); done(null, { apps: onTv }); }
    };
}
function freshTv() {
    onTv = [
        { app: 'A2STVStore.Store', package: 'A2STVStore', name: 'TV-Store', version: '0.3.80', type: 'wgt', removable: true },
        { app: 'I2UuTnjfeL.AquaPlay', package: 'I2UuTnjfeL', name: 'AquaPlay', version: '1.0.0', type: 'wgt', removable: true },
        { app: '9Ur5IzDKqV.TizenYouTube', package: '9Ur5IzDKqV', name: 'YouTube', version: '2.0.0', type: 'wgt', removable: false },
        { app: 'bad id with spaces', package: '', name: 'Not an id', version: '1', type: 'wgt' }
    ];
}

// ---- the service ----------------------------------------------------------------------------------
function call(method, p, data, cb) {
    var headers = {};
    if (data !== null && data !== undefined) { headers['Content-Length'] = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(data); headers['Content-Type'] = Buffer.isBuffer(data) ? 'application/octet-stream' : 'application/json'; }
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, headers: headers }, function (res) {
        var b = ''; res.on('data', function (d) { b += d; });
        res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j, b); });
    });
    req.on('error', cb);
    if (data !== null && data !== undefined) req.write(data);
    req.end();
}
function token() { return fs.readFileSync(path.join(dir, '.a2s-upload-token'), 'utf8').trim(); }
function startService(cb) {
    stderr = '';
    child = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], {
        env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH, A2S_SDB_PORT: String(SDB), A2S_PACKAGE_ID: 'A2STVStore', A2S_INSTALLER_SOCKET: sock },
        stdio: ['ignore', 'ignore', 'pipe']
    });
    child.stderr.on('data', function (d) { stderr += d; });
    var tries = 0, me = child;
    (function waitUp() {
        call('GET', '/ping', null, function (e, code, j) {
            if (e || code !== 200 || !j) { if (++tries > 100 || me.exitCode !== null) fail('the service never answered /ping'); return setTimeout(waitUp, 100); }
            cb(j);
        });
    })();
}
// A file sent in and installed, the way the upload page and the screen do it: cb(the /install answer).
function send(name, buf, extra, cb) {
    call('PUT', '/upload?name=' + encodeURIComponent(name), buf, function (e, code, j) {
        if (e || code !== 200 || !j || !j.ok) fail('upload ' + name + ': ' + code + ' ' + JSON.stringify(j));
        var body = { upload: j.upload.id, token: token(), installed: false };
        Object.keys(extra || {}).forEach(function (k) { body[k] = extra[k]; });
        call('POST', '/install', JSON.stringify(body), function (e2, code2, j2) {
            if (e2 || code2 !== 200 || !j2) fail('install ' + name + ': ' + (e2 ? e2.message : code2));
            cb(j2);
        });
    });
}
function turn(on, cb) {
    call('POST', '/plugins/installer', JSON.stringify({ enabled: on, token: token() }), function (e, code, j) {
        if (e || code !== 200 || !j || !j.ok || j.installerPlugin.on !== on) fail('turning the installer ' + (on ? 'on' : 'off') + ': ' + code + ' ' + JSON.stringify(j));
        cb(j.installerPlugin);
    });
}
function refuseWith(code, message, log) { nextInstall = function (q, done) { done(example.refuse(code, message, log)); }; }
function last() { return seen[seen.length - 1]; }

// ---- 0. the hello, checked ------------------------------------------------------------------------
(function () {
    var good = { tvstore: 1, ok: true, id: 'tv-suite', name: 'TV suite', signs: true, levels: ['public', 'partner', 'other'], prompts: true, types: ['wgt', 'tpk', 'exe'], methods: ['install', 'list', 'reboot'], waitMs: 5, author: new Array(65).join('A') };
    var c = installerplugin.check(good);
    if (c.levels.join() !== 'public,partner' || c.types.join() !== 'wgt,tpk' || c.methods.join() !== 'install,list') fail('the hello keeps only what TV-Store knows: ' + JSON.stringify(c));
    if (c.waitMs !== 300000 || c.author !== new Array(65).join('a')) fail('a wait out of range is the default, the author in lower case: ' + JSON.stringify(c));
    function bad(change, word) {
        var h = JSON.parse(JSON.stringify(good)); change(h);
        try { installerplugin.check(h); } catch (e) { if (e.message.indexOf(word) < 0) fail('a wrong hello must say "' + word + '": ' + e.message); return; }
        fail('a hello that must be refused was taken (' + word + ')');
    }
    bad(function (h) { h.id = 'TV Suite'; }, '"id"');
    bad(function (h) { h.name = ''; }, '"name"');
    bad(function (h) { h.methods = ['list']; }, '"install"');
    bad(function (h) { h.types = []; }, '"types"');
    bad(function (h) { h.levels = []; }, '"levels"');
    bad(function (h) { h.tvstore = 2; }, 'version 2');
    bad(function (h) { h.ok = false; h.message = 'not now'; }, 'not now');
    if (installerplugin.check({ tvstore: 1, ok: true, id: 'x1', name: 'A\u0007B <b>', types: ['wgt'], methods: ['install'] }).name !== 'A B <b>') fail('control characters leave a name; markup stays text for the screen to escape');
})();

// ---- 1. one that signs itself, on a TV without certificates ----------------------------------------
freshTv();
server = example.serve(sock, installer({ id: 'tv-suite', name: 'TV suite', by: 'A maker', version: '1.4', signs: true, levels: ['public', 'partner'], prompts: true }), function () {
    startService(function (ping) {
        var ip = ping.installerPlugin;
        if (!ip || !ip.present || ip.on || ip.id !== 'tv-suite' || ip.name !== 'TV suite' || !ip.signs || !ip.prompts) fail('/ping must list the installer, off: ' + JSON.stringify(ip));
        if (ping.certReady) fail('no certificate was handed over');
        // Off: nothing goes to it.
        send('Probe.wgt', wgt, {}, function (j) {
            if (j.ok || j.code !== 'NO_CERT' || seen.length) fail('an installer that is off gets nothing: ' + JSON.stringify(j) + ' ' + JSON.stringify(seen));
            call('POST', '/plugins/installer', JSON.stringify({ enabled: true }), function (e, code) {
                if (code !== 403) fail('the switch needs the page\'s token, got ' + code);
                turn(true, function () {
                    if (JSON.parse(fs.readFileSync(path.join(dir, '.a2s-plugins.json'), 'utf8')).installer !== 'tv-suite') fail('which installer is on is kept by its id');
                    signer();
                });
            });
        });
    });
});

function signer() {
    call('GET', '/tvapps', null, function (e, code, j) {
        if (e || !j || !j.ok || j.apps.length !== 3) fail('the app list comes from the installer, without the entry that has no id: ' + JSON.stringify(j));
        var yt = j.apps.filter(function (a) { return a.id === '9Ur5IzDKqV.TizenYouTube'; })[0];
        if (!yt || yt.removable !== false || yt.pkgid !== '9Ur5IzDKqV' || yt.title !== 'YouTube') fail('an app of the TV\'s own, as listed: ' + JSON.stringify(yt));
        send('Probe.wgt', wgt, {}, function (j1) {
            var q = last();
            if (!j1.ok || j1.result.via !== 'plugin' || j1.result.plugin !== 'tv-suite' || j1.result.level !== 'partner' || j1.result.certificate !== 'TV suite') fail('a .wgt through the installer: ' + JSON.stringify(j1));
            if (q.method !== 'install' || q.type !== 'wgt' || q.package !== 'A2SProbe01' || q.app !== 'A2SProbe01.Probe' || q.signed !== false || q.tvstore !== 1 || !q.fileThere) fail('what the installer was asked: ' + JSON.stringify(q));
            if (q.names.indexOf('author-signature.xml') >= 0) fail('a package for an installer that signs is not signed here');
            send('Probe.tpk', tpk, {}, function (j2) {
                if (!j2.ok || last().type !== 'tpk' || last().package !== 'org.example.probe') fail('a .tpk through the installer: ' + JSON.stringify(j2) + ' ' + JSON.stringify(last()));
                refusals();
            });
        });
    });
}

function refusals() {
    refuseWith('CERT_MISMATCH', 'another author installed it');
    send('Probe.wgt', wgt, { installed: true }, function (j) {
        if (j.ok || j.code !== 'CERT_MISMATCH' || j.error.indexOf('TV suite signs with') < 0) fail('a mismatch comes back as CERT_MISMATCH: ' + JSON.stringify(j));
        var before = seen.length;
        send('Probe.wgt', wgt, { installed: true, replace: true }, function (j2) {
            var did = seen.slice(before).map(function (q) { return q.method + ':' + q.package; }).join(',');
            if (!j2.ok || did !== 'uninstall:A2SProbe01,install:A2SProbe01') fail('a replace removes through the installer, then installs: ' + did + ' ' + JSON.stringify(j2));
            refuseWith('DENIED', '');
            send('Probe.wgt', wgt, {}, function (j3) {
                if (j3.ok || j3.code !== 'INSTALLER_DENIED' || j3.error.indexOf('TV suite') < 0) fail('a no on the prompt: ' + JSON.stringify(j3));
                refuseWith('PROMPT_TIMEOUT', '');
                send('Probe.wgt', wgt, {}, function (j4) {
                    if (j4.ok || j4.code !== 'INSTALLER_TIMEOUT') fail('a prompt nobody answered: ' + JSON.stringify(j4));
                    refuseWith('FAILED', 'wascmd said no', 'spend time\ninstall failed[118, -12], reason: Author certificate not match :\n');
                    send('Probe.wgt', wgt, {}, function (j5) {
                        if (j5.ok || j5.code !== 'CERT_MISMATCH') fail('the TV\'s own words in the installer\'s log are read like sdbd\'s: ' + JSON.stringify(j5));
                        refuseWith('SOMETHING_NEW', 'a reason of its own');
                        send('Probe.wgt', wgt, {}, function (j6) {
                            if (j6.ok || j6.code !== 'INSTALL_FAILED' || j6.error.indexOf('a reason of its own') < 0 || j6.error.indexOf('SOMETHING_NEW') < 0) fail('a code TV-Store does not know keeps the installer\'s sentence: ' + JSON.stringify(j6));
                            removals();
                        });
                    });
                });
            });
        });
    });
}

function removals() {
    call('POST', '/uninstall', JSON.stringify({ token: token(), id: 'I2UuTnjfeL.AquaPlay' }), function (e, code, j) {
        if (e || !j || !j.ok || !j.result.gone || last().method !== 'uninstall' || last().package !== 'I2UuTnjfeL' || last().app !== 'I2UuTnjfeL.AquaPlay') fail('a removal by app id goes to the installer by package id: ' + JSON.stringify(j) + ' ' + JSON.stringify(last()));
        call('POST', '/uninstall', JSON.stringify({ token: token(), id: '9Ur5IzDKqV.TizenYouTube' }), function (e2, code2, j2) {
            if (!j2 || j2.ok || j2.code !== 'TV_OWN_APP') fail('an app the installer keeps: ' + JSON.stringify(j2));
            var before = seen.length;
            call('POST', '/uninstall', JSON.stringify({ token: token(), id: 'A2STVStore.Store' }), function (e3, code3, j3) {
                if (!j3 || j3.ok || j3.code !== 'SELF' || seen.length !== before) fail('TV-Store is not removed, and the installer is not asked: ' + JSON.stringify(j3));
                call('POST', '/uninstall', JSON.stringify({ token: token(), id: 'Gone000001.App' }), function (e4, code4, j4) {
                    if (!j4 || !j4.ok || !j4.result.already) fail('an app that is not there is gone already: ' + JSON.stringify(j4));
                    turn(false, function () {
                        var n = seen.length;
                        send('Probe.wgt', wgt, {}, function (j5) {
                            if (j5.ok || j5.code !== 'NO_CERT' || seen.length !== n) fail('turned off, nothing goes to it again: ' + JSON.stringify(j5));
                            stopService(); stopInstaller();
                            setTimeout(carrier, 300);
                        });
                    });
                });
            });
        });
    });
}

// ---- 2. one that only carries: this TV-Store signs, and sdbd is still there behind it -------------
var sdbInstalls = 0;
function carrier() {
    freshTv(); seen = [];
    try { fs.unlinkSync(path.join(dir, '.a2s-plugins.json')); } catch (e) {}
    fake.start(SDB, { shell: function (cmd) {
        if (cmd.indexOf('vd_appinstall') >= 0) { sdbInstalls++; return 'spend time for wascmd is [12]ms\nappInstall return : [0]\n'; }
        if (cmd.indexOf('vd_applist') >= 0) return '-------------------------------\n--------------app_tizen_id   =FromSdbd01.App-------------\n--------------app_title   =From sdbd-------------\n--------------is_removable   =1-------------\n-------------------------------\napps count: 1\n';
        return 'unknown\n';
    } }, function (h) {
        sdbd = h;
        server = example.serve(sock, installer({ id: 'sdb-carrier', name: 'Carrier', signs: false, levels: [], prompts: false, methods: ['install'] }), function () {
            startService(function () {
                call('POST', '/cert', JSON.stringify({ certificates: [PUB, PAR] }), function (e, code, j) {
                    if (e || !j || !j.ok) fail('arming: ' + JSON.stringify(j));
                    turn(true, function (st) {
                        if (st.signs || st.prompts || st.methods.join() !== 'install') fail('the carrier as the service sees it: ' + JSON.stringify(st));
                        carried();
                    });
                });
            });
        });
    });
}
function carried() {
    send('Probe.wgt', wgt, {}, function (j) {
        var q = last();
        if (!j.ok || j.result.via !== 'plugin' || sdbInstalls) fail('a signed package through the carrier: ' + JSON.stringify(j));
        if (q.signed !== true || q.names.indexOf('author-signature.xml') < 0 || q.names.indexOf('signature1.xml') < 0) fail('the carrier gets the package this TV-Store signed: ' + JSON.stringify(q));
        call('GET', '/tvapps', null, function (e, code, l) {
            if (!l || !l.ok || l.apps.length !== 1 || l.apps[0].id !== 'FromSdbd01.App') fail('an installer without a list leaves the list to the TV: ' + JSON.stringify(l));
            // A mismatch named in a code: the next certificate on this TV is tried, like after sdbd's words.
            var n = seen.length, turns = 0;
            var no = function (q2, done) { turns++; if (turns < 2) nextInstall = no; done(example.refuse('CERT_MISMATCH', '')); };
            nextInstall = no;
            send('Probe.wgt', wgt, { installed: true }, function (j2) {
                if (j2.ok || j2.code !== 'CERT_MISMATCH' || seen.length - n !== 2) fail('both certificates get their turn with the carrier: ' + (seen.length - n) + ' ' + JSON.stringify(j2));
                // The installer goes away: the install goes the way it went before.
                stopInstaller();
                send('Probe.wgt', wgt, {}, function (j3) {
                    if (!j3.ok || j3.result.via !== 'sdb' || sdbInstalls !== 1) fail('an installer that is gone leaves the install to sdbd: ' + JSON.stringify(j3) + ' ' + sdbInstalls);
                    stopService();
                    setTimeout(pages, 300);
                });
            });
        });
    });
}

// ---- 3. the page ------------------------------------------------------------------------------------
function catalog() {
    return { generatedAt: new Date().toISOString(), providers: [{ id: 'tizen-community',
        releases: [{ tag_name: 'latest', assets: [{ name: 'PartnerApp.wgt', browser_download_url: 'https://example.com/PartnerApp.wgt', size: 1000, digest: 'sha256:' + new Array(65).join('a'), package_id: 'PartApp001', package_version: '2.0.0', required_version: '3.0' }] }],
        catalog: { apps: [{ file: 'PartnerApp.wgt', name: 'PartnerApp', category: 'tools', cert_level: 'partner', description: 'Needs partner' }] } }] };
}
function plug(on, prompts) { return { present: true, on: on, error: null, socket: '/run/tv-store/installer.sock', id: 'tv-suite', name: 'TV suite', by: 'A maker', version: '1.4', about: 'Signs on this TV.', signs: true, levels: ['public', 'partner'], prompts: prompts, types: ['wgt', 'tpk'], methods: ['install', 'uninstall', 'list'], maxBytes: 0, ownCopy: false }; }
function make(o) {
    o.sent = [];
    return harness.page({ catalog: catalog(), installed: { PartApp001: '1.0.0' }, storage: { 'a2s.store.settings': { autoUpdateApps: true } },
        answer: function (m, p, body) {
            if (p === '/ping') return { ok: true, certReady: false, certificates: [], browser: { enabled: true }, sourceOf: {}, remembered: {}, userSettings: {}, ownIp: '192.168.1.9', installerPlugin: o.plug };
            if (p === '/plugins/installer') { o.sent.push(body); o.plug = plug(body.enabled, o.plug.prompts); return { ok: true, installerPlugin: o.plug }; }
            return null;
        } });
}
function pages() {
    // Off: this TV is not armed, and Settings, Plugins has the row and asks before it is turned on.
    var a = { plug: plug(false, true) }, p = make(a);
    p.settle(function () { p.tick(function () {
        if (p.app('c:PartnerApp').can) fail('with the installer off and no certificates nothing can be installed');
        p.press('gear');
        p.settle(function () {
            if (p.html('sheet').indexOf('An installer on this TV, TV suite, is off.') < 0) fail('Settings says there is an installer: ' + p.html('sheet').slice(0, 400));
            p.press('', { 'data-act': 'plugopen', 'data-k': 'plugopen' });
            p.settle(function () {
                var s = p.html('sheet');
                if (s.indexOf('Installer on this TV') < 0 || s.indexOf('data-plugrow="@installer"') < 0 || s.indexOf('A program on this TV') < 0 || s.indexOf('by A maker') < 0) fail('the installer\'s row under Plugins: ' + s.slice(0, 600));
                p.press('', { 'data-plugrow': '@installer', 'data-k': 'plugrow:@installer' });
                p.press('', { 'data-act': 'plugtoggle', 'data-k': 'plugtoggle' });
                p.settle(function () {
                    var q = p.html('sheet');
                    if (a.sent.length) fail('turning it on asks first');
                    if (q.indexOf('While it is on, it will') < 0 || q.indexOf('sign them with its own certificate (Public and Partner)') < 0 || q.indexOf('ask on this TV before every install') < 0 || q.indexOf('nobody at TV-Store has looked at it') < 0) fail('the question before it is turned on: ' + q.slice(0, 900));
                    p.press('', { 'data-act': 'plugaskyes', 'data-k': 'plugaskyes' });
                    p.settle(function () { p.tick(function () {
                        if (a.sent.length !== 1 || a.sent[0].enabled !== true || !a.sent[0].token) fail('a yes turns it on, with the page\'s token: ' + JSON.stringify(a.sent));
                        if (p.html('sheet').indexOf('class="sw on"') < 0) fail('its switch shows on');
                        if (!p.app('c:PartnerApp').can) fail('with the installer on, a Partner app can be installed without certificates: ' + JSON.stringify(p.app('c:PartnerApp')));
                        asks();
                    }); });
                });
            });
        });
    }); });
}
function asks() {
    // On, and it asks on the TV: nothing installs by itself, and Settings says why.
    var b = { plug: plug(true, true) }, p = make(b);
    p.settle(function () { p.tick(function () {
        if (!p.app('c:PartnerApp').can) fail('armed by the installer from the start');
        if (p.installs.length) fail('an installer that asks on the TV gets no unattended update');
        p.press('gear');
        p.settle(function () {
            var s = p.html('sheet');
            if (s.indexOf('Waits while TV suite is on') < 0 || s.indexOf('Installer: TV suite') < 0 || s.indexOf('none needed: TV suite signs with its own') < 0) fail('Settings with the installer on: ' + s.slice(0, 600));
            // On, and it does not ask: updates go by themselves as before.
            var c = { plug: plug(true, false) }, p2 = make(c);
            p2.settle(function () { p2.tick(function () { p2.settle(function () {
                if (p2.installs.length !== 1 || p2.installs[0].packageId !== 'PartApp001') fail('an installer that does not ask lets the update go by itself: ' + JSON.stringify(p2.installs));
                stop();
                console.log('PASS');
                console.log('  the hello is checked; what answers on the socket is off until the screen turns it on');
                console.log('  a signing installer: .wgt and .tpk unsigned, refusals in TV-Store\'s codes, replace, list, removal');
                console.log('  a carrying installer: the signed package, the next certificate, sdbd when it is gone');
                console.log('  the page: armed without certificates, the row and the question, unattended updates wait');
                process.exit(0);
            }); }); });
        });
    }); });
}
