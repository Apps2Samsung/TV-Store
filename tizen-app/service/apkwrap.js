/* Wraps an Android APK in a TizenForge wrapper TPK (#30): .apk sent to /upload, so an Android app
 * can be installed from a phone or PC like a .wgt or .tpk. The same package the TizenForge apk-wrapper
 * makes: bin/TizenForge.Loader.dll, bin/libtfloader.so, res/app/session.json, shared/res/app/apk.json,
 * shared/res/app/<package>.apk, res/app/lib/<libs> and tizen-manifest.xml. Unsigned: the service signs
 * it for this TV as it signs every upload. ES5, Node 4.4.3. */
'use strict';
var fs = require('fs'), path = require('path'), zlib = require('zlib');
var Buf = require('./compat.js');
var zip = require('./zip.js');
var ATL_ROOT = '/opt/usr/apps/io.github.tizenforge.atl/shared/res';
var PACKAGE_METADATA = 'http://tizenforge.github.io/metadata/apk.package';
// TV-Store's service runs under its own Smack label and cannot read the ATL package's files;
// copies kept beside TV-Store's own package (res/atl) are read first.
var RUNTIME = [path.join(__dirname, '..', '..', 'atl'), '/opt/usr/apps/io.github.tizenforge.atl/bin'];
var PRIVILEGES = ['alarm.set', 'appmanager.launch', 'externalstorage', 'internet',
                  'network.get', 'notification', 'packagemanager.info', 'recorder'];

// ---- Android binary XML (AXML): the manifest's package, versionCode and label -------------------
function u16(b, o) { return b.readUInt16LE(o); }
function u32(b, o) { return b.readUInt32LE(o); }
function readStringPool(data, off) {
    var hsz = u16(data, off + 2), count = u32(data, off + 8), flags = u32(data, off + 16), strStart = u32(data, off + 20);
    var utf8 = !!(flags & 0x100), base = off + strStart, out = [];
    for (var i = 0; i < count; i++) {
        var p = base + u32(data, off + hsz + i * 4);
        if (utf8) {
            p += (data[p] & 0x80) ? 2 : 1; p += (data[p] & 0x80) ? 2 : 1;
            var end = data.indexOf(0, p); if (end < 0) end = data.length;
            out.push(data.slice(p, end).toString('utf8'));
        } else {
            var n = u16(data, p); p += 2;
            if (n & 0x8000) { n = ((n & 0x7fff) << 16) | u16(data, p); p += 2; }
            out.push(data.slice(p, p + n * 2).toString('utf16le'));
        }
    }
    return out;
}
function parseAxml(data) {
    var strings = [], elems = [], hsz = u16(data, 2), total = u32(data, 4);
    var pos = hsz, n = Math.min(total || data.length, data.length);
    while (pos + 8 <= n) {
        var typ = u16(data, pos), h = u16(data, pos + 2), sz = u32(data, pos + 4);
        if (!sz) break;
        if (typ === 1) strings = readStringPool(data, pos);
        else if (typ === 0x0102) {
            var nameIdx = u32(data, pos + 20), attrStart = u16(data, pos + 24), attrSize = u16(data, pos + 26), attrCount = u16(data, pos + 28);
            var attrs = {}, a = pos + h + attrStart;
            for (var k = 0; k < attrCount; k++, a += attrSize || 20) {
                var aName = u32(data, a + 4), tType = data[a + 15], tData = u32(data, a + 16);
                var an = aName < strings.length ? strings[aName] : '';
                if (tType === 3) attrs[an] = tData < strings.length ? strings[tData] : '';
                else if (tType === 0x10) attrs[an] = tData | 0;
                else if (tType === 0x12) attrs[an] = !!tData;
                else attrs[an] = tData;
            }
            elems.push({ name: nameIdx < strings.length ? strings[nameIdx] : '', attrs: attrs });
        }
        pos += sz;
    }
    return elems;
}
function apkInfo(apkBuf) {
    var entries = zip.readEntries(apkBuf), m = null;
    for (var i = 0; i < entries.length; i++) if (entries[i].name === 'AndroidManifest.xml') { m = entries[i]; break; }
    if (!m) throw new Error('the APK has no AndroidManifest.xml');
    var elems = parseAxml(m.data), manifest = null, app = null;
    for (var j = 0; j < elems.length; j++) {
        if (elems[j].name === 'manifest') manifest = elems[j].attrs;
        if (elems[j].name === 'application') app = elems[j].attrs;
    }
    if (!manifest || !manifest.package) throw new Error('the APK manifest names no package');
    var label = app && typeof app.label === 'string' && app.label ? app.label : manifest.package;
    return { package: manifest.package, versionCode: manifest.versionCode || 1, label: label };
}

// ---- the APK's signers: v1 certificates (META-INF/*.RSA) and the signing scheme ---------------
function derLen(data, pos) {
    var b = data[pos], n = 1; if (b & 0x80) { n += b & 0x7f; return { len: data.readUIntBE ? data.readUIntBE(pos + 1, n) : 0, size: 1 + n }; }
    return { len: b, size: 1 };
}
function derChildren(data, start, end) {
    var out = [], pos = start; end = end === undefined ? data.length : end;
    while (pos < end) {
        var tag = data[pos], r = derLen(data, pos + 1);
        var hdr = 1 + (r.size), contentStart = pos + hdr, contentEnd = contentStart + r.len;
        if (r.len < 0 || contentEnd > end) break;
        out.push({ tag: tag, start: contentStart, end: contentEnd });
        pos = contentEnd;
    }
    return out;
}
function derWrap(tag, content) {
    var n = content.length, len;
    if (n < 0x80) len = Buf.alloc(1), len[0] = n;
    else { var b = []; for (var v = n; v > 0; v = Math.floor(v / 256)) b.unshift(v & 0xff); len = Buf.from([0x80 | b.length].concat(b)); }
    return Buffer.concat([Buf.from([tag]), len, content]);
}
function v1Certs(entries) {
    var certs = [];
    entries.forEach(function (e) {
        var up = e.name.toUpperCase();
        if (up.indexOf('META-INF/') !== 0 || !/\.(RSA|DSA|EC)$/.test(up)) return;
        try {
            var ci = derChildren(e.data, 0), sd = null;
            for (var i = 0; i < ci.length && !sd; i++) {
                var kids = derChildren(e.data, ci[i].start, ci[i].end);
                for (var j = 0; j < kids.length; j++) if (kids[j].tag === 0x30) { sd = kids[j]; break; }
            }
            if (!sd) return;
            var sk = derChildren(e.data, sd.start, sd.end);
            for (var a = 0; a < sk.length; a++) {
                if (sk[a].tag !== 0xA0) continue;
                var certsIn = derChildren(e.data, sk[a].start, sk[a].end);
                for (var c = 0; c < certsIn.length; c++) if (certsIn[c].tag === 0x30) certs.push(e.data.slice(certsIn[c].start, certsIn[c].end));
                break;
            }
        } catch (err) {}
    });
    return certs;
}
function signingScheme(apkBuf) {
    var eocd = -1;
    for (var i = apkBuf.length - 22; i >= 0 && i >= apkBuf.length - 22 - 65536; i--) if (apkBuf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return 1;
    var cd = apkBuf.readUInt32LE(eocd + 16);
    if (cd < 24 || apkBuf.slice(cd - 16, cd).toString('binary') !== 'APK Sig Block 42') return 1;
    var size = Number(apkBuf.readUInt32LE(cd - 24)) + Number(apkBuf.readUInt32LE(cd - 20)) * 4294967296;
    var start = cd - size - 8, ids = {};
    for (var p = start + 8; p + 12 <= cd - 24;) {
        var plen = Number(apkBuf.readUInt32LE(p)) + Number(apkBuf.readUInt32LE(p + 4)) * 4294967296;
        ids[apkBuf.readUInt32LE(p + 8)] = true; p += 8 + plen;
    }
    return ids[0xf05368c0] ? 3 : ids[0x7109871a] ? 2 : 1;
}

// ---- build the wrapper TPK (stored entries; no signature — the service signs it) -------------
function xmlEscape(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function runtimeFile(name) {
    var tries = RUNTIME.slice();
    if (process.env.A2S_ATL_RUNTIME) tries.unshift(process.env.A2S_ATL_RUNTIME);
    for (var i = 0; i < tries.length; i++) {
        var f = path.join(tries[i], name);
        try { if (fs.statSync(f).isFile()) return fs.readFileSync(f); } catch (e) {}
    }
    throw new Error('an APK is wrapped on the TV with the TizenForge Android runtime (ATL): install TizenForge ATL first (' + name + ' is missing)');
}
function build(apkFile, outFile, cb) {
    try {
        var apkBuf = fs.readFileSync(apkFile);
        var entries = zip.readEntries(apkBuf), info = apkInfo(apkBuf);
        var pkg = info.package;
        if (pkg.length > 127) return cb(new Error('the Android package name is longer than 127 characters'));
        var version = (info.versionCode >>> 24) + '.' + ((info.versionCode >>> 16) & 0xff) + '.' + (info.versionCode & 0xffff);
        var certs = v1Certs(entries), scheme = signingScheme(apkBuf);
        var installed = { package: pkg, version_code: info.versionCode, signers: { scheme: scheme,
            certificates: certs.map(function (c) { return c.toString('base64'); }), lineage: [] } };
        var session = { apk: '../../shared/res/app/' + pkg + '.apk', app_lib: 'lib', atl_dir: ATL_ROOT + '/atl',
            art_root: ATL_ROOT + '/art', odex_stamp: 'none', options: [] };
        var priv = PRIVILEGES.map(function (p) { return '        <privilege>http://tizen.org/privilege/' + p + '</privilege>\n'; }).join('');
        var manifest = '<?xml version="1.0" encoding="UTF-8"?>\n'
            + '<manifest xmlns="http://tizen.org/ns/packages" api-version="4" package="' + xmlEscape(pkg) + '" version="' + version + '">\n'
            + '    <profile name="tv-samsung"/>\n'
            + '    <ui-application appid="' + xmlEscape(pkg) + '" exec="TizenForge.Loader.dll" type="dotnet" multiple="false"\n'
            + '                    taskmanage="true" nodisplay="false" splash-screen-display="true" launch_mode="single">\n'
            + '        <label>' + xmlEscape(info.label) + '</label>\n'
            + '        <metadata key="tizenforge.loader.library" value="' + ATL_ROOT + '/libtfhost.so"/>\n'
            + '        <metadata key="http://samsung.com/tv/metadata/use.network" value="false"/>\n'
            + '        <metadata key="' + PACKAGE_METADATA + '" value="' + xmlEscape(pkg) + '"/>\n'
            + '    </ui-application>\n    <privileges>\n' + priv + '    </privileges>\n</manifest>\n';
        var items = [
            { name: 'bin/TizenForge.Loader.dll', data: runtimeFile('TizenForge.Loader.dll') },
            { name: 'bin/libtfloader.so', data: runtimeFile('libtfloader.so') },
            { name: 'res/app/session.json', data: Buf.from(JSON.stringify(session), 'utf8') },
            { name: 'shared/res/app/apk.json', data: Buf.from(JSON.stringify(installed), 'utf8') },
            { name: 'tizen-manifest.xml', data: Buf.from(manifest, 'utf8') },
            { name: 'shared/res/app/' + pkg + '.apk', data: apkBuf }
        ];
        entries.forEach(function (e) {
            if (e.dir || e.name.indexOf('lib/armeabi-v7a/') !== 0 || e.name.split('/').length !== 3) return;
            items.push({ name: 'res/app/lib/' + e.name.split('/')[2], data: e.data });
        });
        zip.writeFile(outFile, items);
        cb(null, { package: pkg, version: version, label: info.label });
    } catch (e) { return cb(e); }
}

module.exports = { build: build, apkInfo: apkInfo };