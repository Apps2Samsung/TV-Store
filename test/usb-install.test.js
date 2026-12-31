/* Installing to a USB drive (#195) against the real service, a fake sdbd and a fake 9013 WAS daemon.
 * The experiment is off by default (an installPath is ignored and the app goes to the TV's own storage
 * over sdbd); the Settings switch turns it on; /storages then lists the mounted drive; an install with
 * that drive's path goes through the 9013 daemon, not sdbd, and reports it landed on USB; an answer
 * nobody can read counts only when the app arrives in the daemon's list; a refusal in words the service
 * cannot read, no useful answer and an app that never arrives all fall back to the TV's storage; a path
 * that is not a mounted drive is refused; and a file sent in with ?usb=1 carries that wish to the TV's
 * screen. The service runs as a child with its data folder in a temp dir. */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), cp = require('child_process');
var zip = require('../tizen-app/service/zip.js');
var Buf = require('../tizen-app/service/compat.js');
var fake = require('./fake-sdbd.js');

function fail(m) { stop(); console.error('FAIL: ' + m); process.exit(1); }
var SDB = 26196, WAS = 29016, F = path.join(__dirname, 'fixtures');
function pem(f) { return fs.readFileSync(path.join(F, f), 'utf8'); }
var PC = { name: 'PC - Public', authorKeyPem: pem('author.key'), authorCertPem: pem('author.crt'), distributorKeyPem: pem('distributor.key'), distributorCertPem: pem('distributor.crt') };

var dir = path.join(os.tmpdir(), 'a2s-usb-' + process.pid + '-' + Date.now()); fs.mkdirSync(dir);
var MEDIA = path.join(dir, 'media'); fs.mkdirSync(MEDIA);
var DRIVE = path.join(MEDIA, 'USBDriveA1'); fs.mkdirSync(DRIVE);
var WAS_TMP = path.join(dir, 'wastmp'); fs.mkdirSync(WAS_TMP);
// The TV's list of mounts, as the service reads it to say how the drive is mounted.
var MOUNTS = path.join(dir, 'mounts'); fs.writeFileSync(MOUNTS, 'rootfs / rootfs rw 0 0\n/dev/sda1 ' + DRIVE + ' vfat rw,noexec 0 0\n');

var wgt = zip.write([{ name: 'index.html', data: Buf.from('<html></html>') },
    { name: 'config.xml', data: Buf.from('<widget xmlns="http://www.w3.org/ns/widgets" xmlns:tizen="http://tizen.org/ns/widgets" version="1.0.0"><name>Probe</name><tizen:application id="A2SProbe01.Probe" package="A2SProbe01" required_version="2.3"/></widget>') }]);
var tpk = zip.write([{ name: 'bin/native.dll', data: Buf.from('x') },
    { name: 'tizen-manifest.xml', data: Buf.from('<manifest xmlns="http://tizen.org/ns/packages" api-version="6" package="org.a2s.native" version="1.0.0"><ui-application appid="org.a2s.native" exec="native.dll" type="dotnet"><label>Native</label></ui-application></manifest>') }]);
var tpkOld = zip.write([{ name: 'bin/native.dll', data: Buf.from('x') },
    { name: 'tizen-manifest.xml', data: Buf.from('<manifest xmlns="http://tizen.org/ns/packages" api-version="4" package="org.a2s.native" version="1.0.0"><ui-application appid="org.a2s.native" exec="native.dll" type="dotnet"><label>Native</label></ui-application></manifest>') }]);
var OK = 'install A2SProbe01.Probe package_path /x was_install_app return WAS_TRUE installing[100] app_id[A2SProbe01.Probe] install completed\n';

var shells = [];           // every shell command the fake sdbd saw
var wasReply = { status: 200, body: 'install completed' };   // the fake 9013 daemon's next answer
var wasApps = [], wasArrive = false;   // its app list, and whether an install shows up in it
var wasSeen = [];          // the installApp requests the daemon saw
var wasArriveType = null;  // when set: only an install asked with this appType shows up in the list
var wasArriveAfter = 0;    // when set: the install shows up in the list this many ms after it was asked for
var child = null, err = '', handle = null, wasSrv = null;
var WD = setTimeout(function () { stop(); fail('watchdog (40 s)' + (err ? '\n' + err : '')); }, 40000);
function stop() { clearTimeout(WD); if (child) child.kill(); if (handle) try { handle.server.close(); } catch (e) {} if (wasSrv) try { wasSrv.close(); } catch (e) {} }

wasSrv = http.createServer(function (req, res) {
    var q = require('url').parse(req.url, true).query;
    if (q.func === 'getAppList') return res.end(JSON.stringify({ apps: wasApps }));
    if (q.func === 'installApp') { wasSeen.push({ appId: q.appId, appType: q.appType, installPath: q.installPath, packetPath: q.packetPath, id: req.headers.id }); if (wasArrive || (wasArriveType && q.appType === wasArriveType)) { if (wasArriveAfter) setTimeout(function () { wasApps.push(q.appId); }, wasArriveAfter); else wasApps.push(q.appId); } }
    res.statusCode = wasReply.status; res.end(wasReply.body);
});

wasSrv.listen(WAS, '127.0.0.1', function () {
    fake.start(SDB, {
        shell: function (cmd) { shells.push(cmd); return cmd.indexOf('vd_appinstall') >= 0 ? OK : 'ok\n'; }
    }, function (h) {
        handle = h;
        child = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], {
            env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, PATH: process.env.PATH, A2S_SDB_PORT: String(SDB),
                   A2S_WAS9013_PORT: String(WAS), A2S_WAS9013_TMP: WAS_TMP, A2S_WAS9013_CONFIRM_MS: '500', A2S_WAS9013_CONFIRM_EVERY_MS: '50', A2S_MEDIA_DIR: MEDIA, A2S_MOUNTS: MOUNTS },
            stdio: ['ignore', 'ignore', 'pipe'] });
        child.stderr.on('data', function (d) { err += d; });
        var tries = 0;
        (function waitUp() {
            call('GET', '/ping', null, function (e, code) {
                if (e || code !== 200) { if (++tries > 100 || child.exitCode !== null) fail('the service never answered /ping' + (err ? '\n' + err : '')); return setTimeout(waitUp, 100); }
                run();
            });
        })();
    });
});

function call(method, p, data, cb) {
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, headers: data ? { 'Content-Length': data.length, 'Content-Type': typeof data === 'string' ? 'application/json' : 'application/octet-stream' } : {} }, function (res) {
        var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j, b); });
    });
    req.on('error', function (e) { cb(e); });
    if (data) req.write(data);
    req.end();
}
function token() { return fs.readFileSync(path.join(dir, '.a2s-upload-token'), 'utf8').trim(); }
// Upload the probe and install it with the given extra flags; cb(answer, installShellCalls, wasInstallCalls).
function installUpload(flags, cb) {
    var beforeShell = shells.length, beforeWas = wasSeen.length;
    wasApps = wasApps.filter(function (a) { return a !== 'A2SProbe01.Probe'; });   // not on the TV before each try
    call('PUT', '/upload?name=Probe.wgt', wgt, function (e, code, j) {
        if (e || code !== 200 || !j || !j.ok) fail('upload: ' + code + ' ' + JSON.stringify(j));
        var body = { upload: j.upload.id, token: token(), installed: true };
        Object.keys(flags).forEach(function (k) { body[k] = flags[k]; });
        call('POST', '/install', JSON.stringify(body), function (e, code, j) {
            if (e || code !== 200 || !j) fail('install call: ' + code + ' ' + JSON.stringify(j));
            cb(j, shells.slice(beforeShell).filter(function (c) { return c.indexOf('vd_appinstall') >= 0; }), wasSeen.slice(beforeWas));
        });
    });
}

function run() {
    call('POST', '/cert', JSON.stringify({ authorKeyPem: PC.authorKeyPem, authorCertPem: PC.authorCertPem, distributorKeyPem: PC.distributorKeyPem, distributorCertPem: PC.distributorCertPem, certificates: [PC] }), function (e, code, j) {
        if (e || code !== 200 || !j.ok) fail('hand-over: ' + code + ' ' + JSON.stringify(j));

        // 1. Off by default: an installPath is ignored, so the app installs over sdbd and not the daemon.
        installUpload({ installPath: DRIVE }, function (j, sdbCalls, wasCalls) {
            if (!j.ok) fail('off: install failed: ' + JSON.stringify(j));
            if (wasCalls.length !== 0) fail('off: the 9013 daemon must not be used: ' + JSON.stringify(wasCalls));
            if (sdbCalls.length !== 1) fail('off: one sdbd install expected: ' + sdbCalls.length);
            if (j.result.installTarget !== 'internal') fail('off: installTarget should be internal: ' + JSON.stringify(j.result));

            // 2. Turn the switch on; /ping and /storages then report it.
            call('POST', '/settings', JSON.stringify({ usb: { enabled: true } }), function (e, code, j) {
                if (e || code !== 200 || !j.ok || !j.usb || j.usb.enabled !== true) fail('settings on: ' + code + ' ' + JSON.stringify(j));
                call('GET', '/storages', null, function (e, code, j) {
                    if (e || code !== 200 || !j.ok || !j.enabled) fail('/storages: ' + code + ' ' + JSON.stringify(j));
                    if (!j.usb.some(function (d) { return d.path === DRIVE && d.label === 'USBDriveA1'; })) fail('/storages missing the drive: ' + JSON.stringify(j.usb));

                    // 3. On, with the drive's path: the 9013 daemon takes it; no sdbd install; lands on USB.
                    wasReply = { status: 200, body: 'install completed' }; wasArrive = false;
                    installUpload({ installPath: DRIVE }, function (j, sdbCalls, wasCalls) {
                        if (!j.ok) fail('usb: install failed: ' + JSON.stringify(j));
                        if (wasCalls.length !== 1) fail('usb: one 9013 install expected: ' + JSON.stringify(wasCalls));
                        if (wasCalls[0].installPath !== DRIVE) fail('usb: installPath: ' + JSON.stringify(wasCalls[0]));
                        if (wasCalls[0].id !== 'com.samsung.tv.store') fail('usb: caller id: ' + wasCalls[0].id);
                        // The signed copy was made on the drive and handed over where it is: nothing of
                        // it on the TV's own storage, and nothing left behind on the drive.
                        if (wasCalls[0].packetPath.indexOf(path.join(DRIVE, '.a2s-tvstore')) !== 0) fail('usb: the package should be read from the drive: ' + wasCalls[0].packetPath);
                        if (wasCalls[0].appType !== '0') fail('usb: a .wgt is appType 0: ' + JSON.stringify(wasCalls[0]));
                        if (fs.readdirSync(path.join(DRIVE, '.a2s-tvstore')).length) fail('usb: work files stayed on the drive: ' + fs.readdirSync(path.join(DRIVE, '.a2s-tvstore')).join(','));
                        if (fs.readdirSync(dir).some(function (f) { return /^job-/.test(f); })) fail('usb: a work file was made on the TV\'s own storage');
                        if (sdbCalls.length !== 0) fail('usb: sdbd must not be used: ' + sdbCalls.length);
                        if (j.result.installTarget !== 'usb' || j.result.usbConfirmed !== true) fail('usb: should be usb, confirmed: ' + JSON.stringify(j.result));
                        step4();
                    });
                });
            });
        });
    });
}

// 4. An answer nobody can read: an install when the app arrives in the daemon's list...
function step4() {
    wasReply = { status: 200, body: '{"result":"accepted"}' }; wasArrive = true;
    installUpload({ installPath: DRIVE }, function (j, sdbCalls, wasCalls) {
        if (!j.ok || wasCalls.length !== 1 || sdbCalls.length !== 0) fail('arrives: ' + JSON.stringify([j, wasCalls, sdbCalls]));
        if (j.result.installTarget !== 'usb' || j.result.usbConfirmed !== true) fail('arrives: should be usb, confirmed: ' + JSON.stringify(j.result));
        // ...and the TV's own storage when it never does.
        wasArrive = false;
        installUpload({ installPath: DRIVE }, function (j, sdbCalls, wasCalls) {
            // Read from the drive, and only from there: a drive is picked because the TV has no room,
            // so nothing is copied to the TV, not to the daemon's tmp folder (its memory) either. Then
            // it stops: the TV's own storage was not asked for.
            if (j.ok || j.code !== 'USB_FAILED' || wasCalls.length !== 1 || sdbCalls.length !== 0) fail('never arrives: ' + JSON.stringify([j, wasCalls, sdbCalls]));
            if (wasCalls[0].packetPath.indexOf(DRIVE) !== 0) fail('never arrives: read from the drive, no copy on the TV: ' + JSON.stringify(wasCalls));
            if (j.error.indexOf('was not installed: the TV did not put it on the USB drive') < 0 || j.error.indexOf('choose TV storage on its page') < 0) fail('never arrives: the message says what to do: ' + j.error);
            step5();
        });
    });
}

// 5. A refusal in words the service cannot read is not an install: the TV's own storage.
function step5() {
    wasReply = { status: 200, body: '{"errorcode":"102","msg":"not allowed"}' };
    installUpload({ installPath: DRIVE }, function (j, sdbCalls, wasCalls) {
        if (j.ok || j.code !== 'USB_FAILED' || wasCalls.length !== 1 || sdbCalls.length !== 0) fail('refused in other words: ' + JSON.stringify([j, wasCalls, sdbCalls]));
        // The daemon gives no useful answer: the same.
        wasReply = { status: 500, body: '' };
        installUpload({ installPath: DRIVE }, function (j, sdbCalls, wasCalls) {
            if (j.ok || j.code !== 'USB_FAILED' || wasCalls.length !== 1 || sdbCalls.length !== 0) fail('no useful answer: ' + JSON.stringify([j, wasCalls, sdbCalls]));
            stepTpkOld();
        });
    });
}

// A .tpk goes to the daemon too, with appType 0 like a .wgt, read from the drive itself.
// A .tpk for the drive on a set older than Tizen 5.5: turned away before anything is asked of the TV.
function stepTpkOld() {
    var beforeShell = shells.length, beforeWas = wasSeen.length;
    call('PUT', '/upload?name=Native.tpk', tpkOld, function (e, code, j) {
        if (e || code !== 200 || !j || !j.ok) fail('old tpk upload: ' + code + ' ' + JSON.stringify(j));
        call('POST', '/install', JSON.stringify({ upload: j.upload.id, token: token(), installPath: DRIVE, tizen: '4.0' }), function (e, code, r) {
            if (e || !r || r.ok || r.code !== 'USB_FAILED' || r.error.indexOf('a TV with Tizen 4.0 cannot put a .tpk on a USB drive') < 0) fail('old tpk: ' + code + ' ' + JSON.stringify(r));
            if (wasSeen.length !== beforeWas || shells.slice(beforeShell).some(function (c) { return c.indexOf('vd_appinstall') >= 0; })) fail('old tpk: nothing is asked of the TV');
            call('POST', '/upload/discard', JSON.stringify({ token: token() }), function () { stepTpk(); });
        });
    });
}
function stepTpk() {
    wasReply = { status: 200, body: '{"result":"accepted"}' }; wasArrive = false; wasArriveType = '0'; wasArriveAfter = 300;   // long enough for the second request below to meet a running install
    var beforeShell = shells.length, beforeWas = wasSeen.length;
    wasApps = wasApps.filter(function (a) { return a !== 'org.a2s.native'; });
    call('PUT', '/upload?name=Native.tpk', tpk, function (e, code, j) {
        if (e || code !== 200 || !j || !j.ok) fail('tpk upload: ' + code + ' ' + JSON.stringify(j));
        // The same install asked for again while it runs (a second press, or the browser sending the
        // request again after a silent connection): refused, so the first one keeps its files.
        var again = null, ask = JSON.stringify({ upload: j.upload.id, token: token(), installed: false, installPath: DRIVE });
        setTimeout(function () { call('POST', '/install', ask, function (e2, c2, j2) { again = j2 || { error: String(e2) }; }); }, 150);
        call('POST', '/install', ask, function (e, code, j) {
            if (!again || again.ok !== false || again.code !== 'BUSY' || !/still installing/.test(again.error)) fail('tpk: a second request for the running install should be refused as busy: ' + JSON.stringify(again));
            var was = wasSeen.slice(beforeWas), sdb = shells.slice(beforeShell).filter(function (c) { return c.indexOf('vd_appinstall') >= 0; });
            wasArriveType = null; wasArriveAfter = 0;
            if (e || !j.ok) fail('tpk: ' + JSON.stringify(j));
            if (was.map(function (w) { return w.appType; }).join(',') !== '0') fail('tpk: appType 0, once: ' + JSON.stringify(was));
            if (!/\.tpk$/.test(was[0].packetPath)) fail('tpk: the installer should be handed a file named .tpk: ' + was[0].packetPath);
            if (fs.readdirSync(path.join(DRIVE, '.a2s-tvstore')).some(function (n) { return /\.tpk$/.test(n); })) fail('tpk: the renamed work file should not stay on the drive');
            if (sdb.length !== 0 || j.result.installTarget !== 'usb' || j.result.usbConfirmed !== true) fail('tpk: should be on the drive, confirmed: ' + JSON.stringify([j.result, sdb]));
            step6();
        });
    });
}

// 6. A path that is not a mounted drive is refused; the check answers; a sender's wish reaches the screen.
function step6() {
    installUpload({ installPath: path.join(MEDIA, 'nope') }, function (j, sdbCalls, wasCalls) {
        if (j.ok || j.code !== 'BAD_INSTALL_PATH') fail('bad path should be refused: ' + JSON.stringify(j));
        if (wasCalls.length || sdbCalls.length) fail('bad path must install nothing: ' + JSON.stringify([wasCalls, sdbCalls]));
        call('POST', '/usb/probe', '{}', function (e, code, j) {
            if (e || code !== 200 || !j.ok || j.status !== 200 || !j.drives.some(function (d) { return d.label === 'USBDriveA1'; })) fail('/usb/probe: ' + code + ' ' + JSON.stringify(j));
            // The check says what the drive looks like: how it is mounted, its top folder, app2usb.
            call('GET', '/logs', null, function (e2, c2, l) {
                var line = (l && l.logs || []).filter(function (x) { return x.indexOf('usb: check, the drive USBDriveA1: ') >= 0; }).pop() || '';
                if (line.indexOf('mounted as /dev/sda1 vfat (rw,noexec)') < 0 || line.indexOf('top folder ') < 0 || line.indexOf('no app2usb folder') < 0) fail('the check should describe the drive: ' + line);
            });
            call('PUT', '/upload?name=Probe.wgt&usb=1', wgt, function (e, code, j) {
                if (e || code !== 200 || !j.ok || j.upload.usb !== true) fail('upload with the wish: ' + code + ' ' + JSON.stringify(j));
                if (!j.usb || j.usb.enabled !== true || j.usb.drives !== 1 || j.usb.tpk !== true) fail('the upload answer should say what the TV offers: ' + JSON.stringify(j.usb));
                // Sent for the drive, so it waits on the drive and not on the TV's own storage.
                if (!fs.existsSync(path.join(DRIVE, '.a2s-tvstore', 'upload.pkg')) || fs.existsSync(path.join(dir, 'upload.pkg'))) fail('a file sent for the drive should wait on the drive');
                call('GET', '/uploads', null, function (e, code, j) {
                    if (e || code !== 200 || !j.pending || j.pending.usb !== true) fail('/uploads should carry the wish: ' + JSON.stringify(j));
                    call('PUT', '/upload?name=Probe.wgt', wgt, function (e, code, j) {
                        if (e || code !== 200 || !j.ok || j.upload.usb !== false) fail('upload without the wish: ' + JSON.stringify(j));
                        if (j.install !== null || j.upload.auto !== false) fail('nothing installs by itself unasked: ' + JSON.stringify(j));
                        if (fs.existsSync(path.join(DRIVE, '.a2s-tvstore', 'upload.pkg')) || !fs.existsSync(path.join(dir, 'upload.pkg'))) fail('the file it replaced should be gone from the drive, and this one on the TV');
                        return step7();
                    });
                });
            });
        });
    });
}

// 7. Sent to be installed on the drive right away: the service says the screen takes it, the sender
// can read how it fared, and without usb=1 or with the experiment off the file waits for OK instead.
function step7() {
    call('PUT', '/upload?name=Probe.wgt&usb=1&install=1', wgt, function (e, code, j) {
        if (e || code !== 200 || !j.ok || !j.install || j.install.auto !== true || j.upload.auto !== true) fail('install now: ' + code + ' ' + JSON.stringify(j));
        var id = j.upload.id;
        call('GET', '/upload/result?id=' + id, null, function (e, code, j) {
            if (e || code !== 200 || j.result.state !== 'waiting') fail('result while waiting: ' + code + ' ' + JSON.stringify(j));
            call('GET', '/upload/result?id=nope', null, function (e, code) {
                if (code !== 404) fail('result of a file nobody sent: ' + code);
                // The screen takes it: the same install a press would start, with the drive's path.
                wasReply = { status: 200, body: 'install completed' }; wasArrive = false;
                call('POST', '/install', JSON.stringify({ upload: id, token: token(), installed: true, installPath: DRIVE }), function (e, code, j) {
                    if (e || !j.ok || j.result.installTarget !== 'usb') fail('the install the screen starts: ' + JSON.stringify(j));
                    call('GET', '/upload/result?id=' + id, null, function (e, code, j) {
                        if (e || code !== 200 || j.result.state !== 'done' || j.result.target !== 'usb' || j.result.confirmed !== true) fail('result after: ' + JSON.stringify(j));
                        step8();
                    });
                });
            });
        });
    });
}

function step8() {
    // A .tpk sent for the drive is taken the same way as a .wgt (Apps2Samsung sends both).
    call('PUT', '/upload?name=Native.tpk&usb=1&install=1', tpk, function (e, code, j) {
        if (e || !j.ok || !j.install || j.install.auto !== true || j.install.why) fail('a .tpk sent for the drive: ' + JSON.stringify(j));
        step8b();
    });
}
function step8b() {
    call('PUT', '/upload?name=Probe.wgt&install=1', wgt, function (e, code, j) {
        if (e || !j.ok || j.install !== null || j.upload.auto !== false) fail('install=1 without usb=1 asks for nothing: ' + JSON.stringify(j));
        call('POST', '/settings', JSON.stringify({ usb: { enabled: false } }), function () {
            call('PUT', '/upload?name=Probe.wgt&usb=1&install=1', wgt, function (e, code, j) {
                if (e || !j.ok || j.install.auto !== false || j.install.why !== 'usb-off' || j.upload.auto !== false) fail('with the experiment off it waits: ' + JSON.stringify(j));
                stop();
                console.log('PASS: off by default, the switch, /storages, a 9013 install, an unknown answer checked against the app list, three failures that stop without touching the TV\'s own storage, a bad path, the check, a sender\'s wish, install now, work files on the drive, a .tpk');
            });
        });
    });
}
