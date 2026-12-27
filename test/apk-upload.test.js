/* An APK sent to /upload (#30): the service wraps it in a TizenForge wrapper TPK (apkwrap.js) and
 * lists the wrapped package under /uploads. The APK here is a stored zip holding AndroidManifest.xml
 * (manifest.bin, NewPipe's) and one armeabi-v7a library; the runtime files come from A2S_ATL_RUNTIME.
 * The service is started as a child with its data folder in a temp dir (TMPDIR, HOME). */
'use strict';
var fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), cp = require('child_process');
var zip = require('../tizen-app/service/zip.js');
var Buf = require('../tizen-app/service/compat.js');

function fail(m) { try { child.kill(); } catch (e) {} console.error('FAIL: ' + m); process.exit(1); }
var dir = path.join(os.tmpdir(), 'a2s-apk-' + process.pid + '-' + Date.now()); fs.mkdirSync(dir);
var atl = path.join(dir, 'atl-bin'); fs.mkdirSync(atl);
fs.writeFileSync(path.join(atl, 'TizenForge.Loader.dll'), Buf.from('loader'));
fs.writeFileSync(path.join(atl, 'libtfloader.so'), Buf.from('loader-so'));
var apk = zip.write([{ name: 'AndroidManifest.xml', data: fs.readFileSync(path.join(__dirname, 'fixtures', 'manifest.bin')) },
    { name: 'lib/armeabi-v7a/libprobe.so', data: Buf.from('so') }]);
var child = cp.spawn(process.execPath, [path.join(__dirname, '..', 'tizen-app', 'service', 'index.js')], { env: { HOME: dir, TMPDIR: dir, TMP: dir, TEMP: dir, A2S_ATL_RUNTIME: atl, PATH: process.env.PATH }, stdio: ['ignore', 'ignore', 'pipe'] }), err = '';
child.stderr.on('data', function (d) { err += d; });
var WD = setTimeout(function () { child.kill(); fail('watchdog (15 s)' + (err ? '\n' + err : '')); }, 15000);

function call(method, p, data, cb) {
    var req = http.request({ host: '127.0.0.1', port: 8077, path: p, method: method, headers: data ? { 'Content-Length': data.length, 'Content-Type': typeof data === 'string' ? 'application/json' : 'application/octet-stream' } : {} }, function (res) {
        var b = ''; res.on('data', function (d) { b += d; }); res.on('end', function () { var j = null; try { j = JSON.parse(b); } catch (e) {} cb(null, res.statusCode, j, b); });
    });
    req.on('error', function (e) { cb(e); });
    if (data) req.write(data);
    req.end();
}
function done(ok) { clearTimeout(WD); child.kill(); try { fs.readdirSync(atl).forEach(function (f) { fs.unlinkSync(path.join(atl, f)); }); fs.rmdirSync(atl); fs.readdirSync(dir).forEach(function (f) { var p = path.join(dir, f); if (fs.statSync(p).isDirectory()) { fs.readdirSync(p).forEach(function (g) { fs.unlinkSync(path.join(p, g)); }); fs.rmdirSync(p); } else fs.unlinkSync(p); }); fs.rmdirSync(dir); } catch (e) {} if (!ok) process.exit(1); console.log('PASS: an APK is wrapped in a TizenForge TPK and listed under /uploads'); process.exit(0); }

var tries = 0;
(function waitUp() {
    call('GET', '/ping', null, function (e, code) {
        if (e || code !== 200) { if (++tries > 100 || child.exitCode !== null) fail('the service never answered /ping' + (err ? '\n' + err : '')); return setTimeout(waitUp, 100); }
        run();
    });
})();

function run() {
    call('GET', '/upload', null, function (e, code, j, body) {
        if (e || code !== 200 || body.indexOf('.apk') < 0) fail('the upload page does not offer APK (' + code + ')');
        call('PUT', '/upload?name=Probe.apk', apk, function (e, code, j) {
            if (e || code !== 200 || !j || !j.ok) fail('an APK must be taken: ' + code + ' ' + JSON.stringify(j));
            var up = j.upload;
            if (up.ids.kind !== 'tpk' || up.ids.appId !== 'org.schabi.newpipe' || up.ids.packageId !== 'org.schabi.newpipe' || up.ids.version !== '0.0.1017' || up.ids.name !== 'org.schabi.newpipe') fail('odd upload record ' + JSON.stringify(up));
            var tpk = fs.readFileSync(path.join(dir, 'upload.pkg'));
            if (up.size !== tpk.length) fail('the size is not the wrapped package\'s: ' + up.size + ' vs ' + tpk.length);
            var entries = zip.readEntries(tpk), names = entries.map(function (x) { return x.name; });
            ['bin/TizenForge.Loader.dll', 'bin/libtfloader.so', 'res/app/session.json', 'shared/res/app/apk.json', 'tizen-manifest.xml', 'shared/res/app/org.schabi.newpipe.apk', 'res/app/lib/libprobe.so'].forEach(function (n) { if (names.indexOf(n) < 0) fail('the wrapper TPK has no ' + n + ': ' + names.join(', ')); });
            if (names.indexOf('author-signature.xml') >= 0) fail('the wrapper must be unsigned for the service to sign it');
            call('GET', '/uploads', null, function (e, code, j) {
                if (e || code !== 200 || !j.pending || j.pending.id !== up.id) fail('/uploads does not list the APK: ' + JSON.stringify(j));
                done(true);
            });
        });
    });
}