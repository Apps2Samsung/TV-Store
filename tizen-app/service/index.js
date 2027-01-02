/* TV-Store background service (#844): the control plane the on-screen UI drives over loopback HTTP,
 * and the install pipeline (download -> sign -> push -> vd_appinstall) over the sdb client.
 *
 * Opening a raw socket to sdbd and running a real HTTP server on loopback are both proven on retail
 * (the tessel SMB proxy, and the #844 phase-0 probe). The sdb transport here is proven end to end
 * against a fake sdbd (test/run.js). The one not-yet-ready step is signer.sign (see signer.js).
 */
'use strict';
var http = require('http');
var https = require('https');
var os = require('os');
var url = require('url');
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var sdb = require('./sdb.js');
var relayMod = require('./relay.js');
var signer = require('./signer.js');
var zip = require('./zip.js');
var catalogTrust = require('./catalog.js');
var CATALOG_KEY = require('./catalog-key.js');
var manifest = require('./manifest.js');
var refusals = require('./refusal.js');
var certs = require('./certs.js');
var sdbhosts = require('./sdbhosts.js');
var ownaddr = require('./ownaddr.js');
var wascmd = require('./wascmd.js');
var was9013 = require('./was9013.js');
var iconsMod = require('./icons.js');
var selfupdate = require('./selfupdate.js');
var repos = require('./repos.js');
var pkgid = require('./pkgid.js');
var plugins = require('./plugins.js');
var langMod = require('./lang.js'), langBundled = require('./lang-bundled.js');
var storePage = require('./storepage.js');
var usersettings = require('./usersettings.js');
var tvapps = require('./tvapps.js');
var waslog = require('./waslog.js');
var backup = require('./backup.js');
var updater = require('./updater.js');
var installerplugin = require('./installerplugin.js');
var ipfailover = require('./ipfailover.js');

var PORT = 8077;
// sdbd's port; a test points the service at a fake sdbd (test/install.test.js).
function validPort(n) { return typeof n === 'number' && isFinite(n) && n === Math.floor(n) && n >= 1 && n <= 65535; }
function parsePort(v, dflt) { var n = parseInt(v, 10); return validPort(n) ? n : dflt; }
var SDB_PORT = parsePort(process.env.A2S_SDB_PORT, 26101);
// The on-TV sdb relay listens here (TV-Store#52). Default 26201; env override for a test.
var RELAY_PORT_DEFAULT = 26201;
// Why a port will not do for the relay, or null when it will. A bad port used to be saved and then
// fail to bind on every boot with nothing but a log line, so Settings refuses it up front instead.
function relayPortProblem(n) {
    if (!validPort(n) || n < 1024) return 'the relay port must be a number from 1024 to 65535';
    if (n === PORT) return 'port ' + n + ' is TV-Store\'s own';
    if (n === SDB_PORT) return 'port ' + n + ' is sdbd\'s own';
    return null;
}
function parseRelayPort(v, dflt) { var n = parseInt(v, 10); return relayPortProblem(n) ? dflt : n; }
var RELAY_PORT = parseRelayPort(process.env.A2S_RELAY_PORT, RELAY_PORT_DEFAULT);
// Another app's sdb tunnel on loopback (#90): Vetro holds sdbd's one connection and shares it on
// 127.0.0.1:26201 (the port TV-Store's relay defaults to as well). Env override for a test.
var TUNNEL_PORT = parsePort(process.env.A2S_TUNNEL_PORT, 26201);
// Signed by the Apps2Samsung catalog workflow; see catalog.js for why the content is checked
// instead of the connection.
var CATALOG_URL = process.env.A2S_CATALOG_URL || 'https://apps2samsung.com/catalog/resolved.json.signed';
// A test signs its own catalog: A2S_CATALOG_KEY names a PEM file with the key that verifies it.
var CATALOG_KEY_PEM = CATALOG_KEY;
if (process.env.A2S_CATALOG_KEY) { try { CATALOG_KEY_PEM = fs.readFileSync(process.env.A2S_CATALOG_KEY, 'utf8'); } catch (e) {} }
// A test points host names at its own server, the way curl --resolve does: "host=127.0.0.1:port,...".
// The independent repositories may not use an IP address or localhost (repos.js), so a test needs this.
var RESOLVE = {};
String(process.env.A2S_RESOLVE || '').split(',').forEach(function (p) { var m = /^([^=]+)=([^:]+):(\d+)$/.exec(p.trim()); if (m) RESOLVE[m[1].toLowerCase()] = { host: m[2], port: parseInt(m[3], 10) }; });
var STAGING = process.env.A2S_STAGING || '/home/owner/share/tmp/sdk_tools';   // where sdbd accepts a pushed .wgt (A2S_STAGING: a test's own folder)
// How a signed package reaches the TV's installer (#57): see the installer block below the log.
var LOGS = [];
var CERT_NAME = '.a2s-tvstore-certs.json';
// Where the handed-over certificate is kept, best first: the package's private data folder
// (what the page's tizen.filesystem calls wgt-private), which survives a reboot and an upgrade.
// The service runs from /opt/usr/apps/<pkg>/res/wgt/service, read-only, and $HOME (/home/owner)
// is not writable for it (both seen on a 2019 Tizen 5.0 set, #881); the data folder lives under
// apps_rw instead. /tmp is the last resort: it survives an app restart, not a reboot, and is
// where 0.3.3 ended up, so a certificate found there is moved up.
// The package id, from where the service runs (/opt/usr/apps/<pkg>/res/wgt/service). A runtime
// that gives the script no __dirname gets the id TV-Store ships with.
var PKG = typeof __dirname === 'string' ? path.basename(path.resolve(__dirname, '../../..')) : 'A2STVStore';
var CERT_DIRS = ['/opt/usr/home/owner/apps_rw/' + PKG + '/data', '/home/owner/apps_rw/' + PKG + '/data', process.env.HOME, '/tmp']
    .filter(function (d) { return !!d; });
var CERT_FILE = null, CERT_ERROR = null;
var CERTS = null;
var CATALOG = null;        // { catalog, payload, index, at } once a signed catalog verified
// Where the service keeps files: the first of the folders it may write. The log and the packages
// being installed live here, not in /tmp, which is RAM on many sets.
var DATA_DIRS = ['/opt/usr/home/owner/apps_rw/' + PKG + '/data', '/home/owner/apps_rw/' + PKG + '/data', os.tmpdir ? os.tmpdir() : '/tmp', '/tmp'];
var DATA_DIR = null;
for (var di = 0; di < DATA_DIRS.length && !DATA_DIR; di++) {
    try { var probe = path.join(DATA_DIRS[di], '.a2s-write-test'); fs.writeFileSync(probe, ''); fs.unlinkSync(probe); DATA_DIR = DATA_DIRS[di]; } catch (e) {}
}
// The log, on disk so it survives the service going down (the Tizen 6 report: the service vanished
// mid-install and the in-memory log with it). The previous run's log is kept next to it. Anyone on
// the LAN can read both at http://<TV IP>:8077/log.txt; they hold no keys.
var LOG_FILE = DATA_DIR ? path.join(DATA_DIR, 'tvstore.log') : null, LOG_PREV = LOG_FILE ? LOG_FILE.replace(/\.log$/, '.prev.log') : null;
if (LOG_FILE) { try { fs.renameSync(LOG_FILE, LOG_PREV); } catch (e) {} }
function log(m) {
    var l = new Date().toISOString() + ' ' + m; LOGS.push(l); if (LOGS.length > 300) LOGS.shift(); try { console.log(l); } catch (e) {}
    if (!LOG_FILE) return;
    try { if (fs.statSync(LOG_FILE).size > 512 * 1024) fs.renameSync(LOG_FILE, LOG_PREV); } catch (e) {}
    try { fs.appendFileSync(LOG_FILE, l + '\n'); } catch (e) {}
}
// Verbose logging (#31): off by default so the log a user sends stays readable; the page turns it
// on from Settings when a problem needs more. Kept in a file next to the log so it survives a restart.
// Verbose lines start with "verbose" and never contain " install:", which the page reads as progress.
// Never log key material: the /cert body is not logged, only that it arrived.
// The package's version, for the first line of every run: a log someone sends then says which
// TV-Store wrote it (Apps2Samsung#1276 came with one that did not). config.test.js keeps it equal
// to config.xml and the page's.
var VERSION = '0.3.87';
var VERBOSE_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-verbose') : null;
var VERBOSE = false;
try { VERBOSE = !!(VERBOSE_FILE && fs.existsSync(VERBOSE_FILE)); } catch (e) {}
function logv(m) { if (VERBOSE) log('verbose ' + m); }
// What the screen worked out, for a verbose log (which catalog app it gave a package to): the
// service cannot see that. At most 40 lines of 400 characters, one line each, and never the
// " install:" the page reads as progress.
function logPage(lines) {
    if (!VERBOSE || !Array.isArray(lines)) return 0;
    var n = 0;
    lines.slice(0, 40).forEach(function (l) {
        if (typeof l !== 'string' || !l) return;
        logv('page: ' + l.replace(/[\r\n]+/g, ' ').replace(/install:/g, 'install').slice(0, 400));
        n++;
    });
    return n;
}
function setVerbose(on) {
    on = !!on;
    if (on === VERBOSE) return;
    VERBOSE = on;
    try { if (on) fs.writeFileSync(VERBOSE_FILE, ''); else fs.unlinkSync(VERBOSE_FILE); } catch (e) {}
    log('verbose logging ' + (on ? 'on' : 'off'));
    if (on) logPlatform();
}
// What this TV is, for a verbose log: OS, Node, every network address, the folders in use.
function logPlatform() {
    var nets = [];
    try { var ifs = os.networkInterfaces();
        for (var n in ifs) for (var i = 0; i < ifs[n].length; i++) nets.push(n + ' ' + ifs[n][i].family + ' ' + ifs[n][i].address + (ifs[n][i].internal ? ' (internal)' : ''));
    } catch (e) { nets.push('networkInterfaces failed: ' + e.message); }
    logv('platform: ' + os.type() + ' ' + os.release() + ' ' + process.arch + ', node ' + process.version + ', pid ' + process.pid + ', uptime ' + Math.round(os.uptime()) + ' s');
    logv('platform: network ' + nets.join('; '));
    logv('platform: package ' + PKG + ', data ' + DATA_DIR + ', cert ' + (CERT_FILE || 'none yet') + ', cert folders ' + CERT_DIRS.join(', '));
}

// How a signed package reaches the TV's installer (#57): wascmd run by the service itself when this
// Node can start it, the binary is there and this service may run it (no Host PC IP involved), else
// pushed to sdbd and installed with vd_appinstall as before. Two Tizen 9 sets (#67, #68) showed what
// merely starting wascmd can cost: 0.3.16 ran it without arguments at start-up for its usage text,
// the fork took the service's host process down on most starts, before the service was up, and the
// TV said EACCES on the starts it survived. So nothing is started at start-up any more; the kernel
// is asked first, without a fork, whether this service may run the binary at all (wascmd.status());
// a marker file stands in the data folder while wascmd runs, so a service that finds it at start
// knows the last run died inside that call and keeps to sdbd from then on; and a spawn that fails
// outright (EACCES, ENOENT) is remembered the same way. A 2019 Tizen 5.0 set then showed the end of
// it (#57): there the run is allowed and the fork still takes the service down before anything is
// installed. So since 0.3.20 wascmd is off by default: the mode is 'sdb' unless the Settings switch
// "Try the TV's own installer" was turned on (kept in the data folder as mode 'auto' with optIn,
// so an older file's 'auto', which meant the default then, is not read as a choice), or
// A2S_INSTALLER=sdb|auto in the environment (a test); setting 'auto' from Settings forgets what was
// learned. INSTALLER_LAST says which way the last install took.
var INSTALLER_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-installer.json') : null;
var WASCMD_MARK = DATA_DIR ? path.join(DATA_DIR, '.a2s-wascmd-running') : null;
var INSTALLER_CFG = { mode: 'sdb', off: null };   // off: { why, at } once wascmd is not to be tried again on this TV
try {
    if (INSTALLER_FILE) {
        var ic = JSON.parse(fs.readFileSync(INSTALLER_FILE, 'utf8'));
        if (ic && typeof ic === 'object') {
            if (ic.mode === 'auto' && ic.optIn === true) { INSTALLER_CFG.mode = 'auto'; INSTALLER_CFG.optIn = true; }
            if (ic.off && typeof ic.off === 'object' && ic.off.why) INSTALLER_CFG.off = { why: String(ic.off.why), at: ic.off.at || null };
        }
    }
} catch (e) {}
var INSTALLER_ENV = /^(sdb|auto)$/.test(process.env.A2S_INSTALLER || '') ? process.env.A2S_INSTALLER : null;
var INSTALLER_LAST = null;

// Installing onto a USB drive through the TV's 9013 WAS daemon (#195), EXPERIMENTAL and off by default.
// The switch in Settings keeps it on (persisted here); A2S_USB=on forces it for a test. The drives are
// the mounted directories under MEDIA_DIR; a test points MEDIA_DIR at a scratch folder.
var MEDIA_DIR = process.env.A2S_MEDIA_DIR || '/opt/media';
var USB_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-usb.json') : null;
var USB_CFG = { enabled: false };
try {
    if (USB_FILE) { var uc = JSON.parse(fs.readFileSync(USB_FILE, 'utf8')); if (uc && typeof uc === 'object' && uc.enabled === true) USB_CFG.enabled = true; }
} catch (e) {}
var USB_ENV = /^(on|off)$/.test(process.env.A2S_USB || '') ? process.env.A2S_USB : null;
function usbWanted() { return USB_ENV ? USB_ENV === 'on' : USB_CFG.enabled; }
function usbStatus() { return { enabled: usbWanted(), env: !!USB_ENV, mediaDir: MEDIA_DIR, last: INSTALLER_LAST === 'was9013' ? 'usb' : null }; }
function saveUsb() { try { if (USB_FILE) fs.writeFileSync(USB_FILE, JSON.stringify({ enabled: USB_CFG.enabled })); } catch (e) { log('usb: cannot save settings: ' + e.message); } }
function applyUsbSettings(u) {
    if (USB_ENV || USB_CFG.enabled === u.enabled) return;   // forced by the environment, or no change
    USB_CFG.enabled = u.enabled;
    saveUsb();
    log('usb: installing to a USB drive is ' + (u.enabled ? 'on (experiment, the switch in Settings)' : 'off again (the switch in Settings)'));
}
// The mounted removable drives: the directories under MEDIA_DIR whose name looks like a USB or SD mount.
// No free-space figure: Node 4.4.3 has no statfs, and the page shows the drive by name until a reliable
// size can be read over the channel.
function usbStorages() {
    var out = [];
    var names;
    try { names = fs.readdirSync(MEDIA_DIR); } catch (e) { return out; }
    // mount: the directory sits on another device than MEDIA_DIR, as a plugged-in drive does. Not a
    // filter (what a set leaves behind after a drive is pulled is not known yet), only a word for the log.
    var parentDev = null;
    try { parentDev = fs.statSync(MEDIA_DIR).dev; } catch (e) {}
    names.forEach(function (n) {
        if (!n || n.charAt(0) === '.') return;
        if (!/usb|sd[a-z]?\d|removable|drive/i.test(n)) return;
        var p = path.join(MEDIA_DIR, n), st;
        try { st = fs.statSync(p); } catch (e) { return; }
        if (st && st.isDirectory()) out.push({ path: p, label: n, mount: parentDev !== null && st.dev !== parentDev });
    });
    return out;
}
// What a drive looks like to this service, for the log (#195): how it is mounted (file system, read
// only or not), what is in its top folder, and what the TV's installer keeps in `app2usb`, the folder
// it put a drive install in on the one TV where the path was read back. Nothing is decided on it: a
// small .wgt that installed on a drive one day and not the next, with room free on the TV, leaves the
// drive itself as the thing to look at. Names only, never file contents.
var MOUNTS_FILE = process.env.A2S_MOUNTS || '/proc/mounts';
function driveState(drive) {
    var lines = [];
    function names(dir) {
        var all = fs.readdirSync(dir);
        return all.length + ' entr' + (all.length === 1 ? 'y' : 'ies') + (all.length ? ': ' + all.slice(0, 30).join(', ') + (all.length > 30 ? ', ...' : '') : '');
    }
    try {
        var mounted = fs.readFileSync(MOUNTS_FILE, 'utf8').split('\n').filter(function (l) { return l.split(' ')[1] === drive.path; });
        lines.push(mounted.length ? 'mounted as ' + mounted.map(function (l) { var f = l.split(' '); return f[0] + ' ' + f[2] + ' (' + f[3] + ')'; }).join('; ') : 'not in the TV\'s list of mounts');
    } catch (e) { lines.push('the TV\'s list of mounts could not be read (' + (e.code || e.message) + ')'); }
    try { lines.push('top folder ' + names(drive.path)); } catch (e) { lines.push('top folder could not be read (' + (e.code || e.message) + ')'); }
    try { lines.push('app2usb ' + names(path.join(drive.path, 'app2usb'))); }
    catch (e) { lines.push(e.code === 'ENOENT' ? 'no app2usb folder' : 'app2usb could not be read (' + (e.code || e.message) + ')'); }
    return drive.label + ': ' + lines.join('; ');
}
function logDrives(prefix) {
    var drives = usbStorages();
    if (!drives.length) return log(prefix + 'no drive under ' + MEDIA_DIR);
    drives.forEach(function (d) { try { log(prefix + 'the drive ' + driveState(d)); } catch (e) { log(prefix + 'the drive ' + d.label + ' could not be looked at (' + e.message + ')'); } });
}
// The TV's own install log (waslog.js): its app service copies it into a folder Log at the top of a
// drive, when the drive is plugged in or the TV starts with it in. make: put the folder there when it
// is missing, so the next plug-in or restart fills it. -> { made: [labels], have: [labels], files, lines }.
function tvLog(make) {
    var out = { made: [], have: [], files: 0, lines: [] };
    usbStorages().forEach(function (d) {
        var dir = path.join(d.path, waslog.FOLDER), names;
        try {
            if (!fs.existsSync(dir)) { if (!make) return; fs.mkdirSync(dir); out.made.push(d.label); return; }
            out.have.push(d.label);
            names = fs.readdirSync(dir).filter(function (n) { return waslog.FILE.test(n); }).sort();
        } catch (e) { log('usb: the folder ' + dir + ' could not be made or read (' + (e.code || e.message) + ')'); return; }
        names.forEach(function (n) {
            try {
                var f = path.join(dir, n), st = fs.statSync(f);
                // The tail is what happened last; a log of many megabytes is not read whole.
                var from = Math.max(0, st.size - 512 * 1024), buf = new Buffer(st.size - from), fd = fs.openSync(f, 'r');
                try { fs.readSync(fd, buf, 0, buf.length, from); } finally { fs.closeSync(fd); }
                out.files++;
                out.lines = out.lines.concat(waslog.parse(buf.toString('utf8')));
            } catch (e) { log('usb: the TV\'s log ' + n + ' could not be read (' + (e.code || e.message) + ')'); }
        });
    });
    out.lines.sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
    return out;
}
// What the TV's own log last said about appId, as words for TV-Store's log: '' when no drive holds
// that log or it does not name the app.
function tvLogAbout(appId) {
    var by = waslog.lastByApp(tvLog(false).lines), hit = '';
    for (var k in by) if (by.hasOwnProperty(k) && waslog.about(k, appId)) hit = 'the TV\'s own log, ' + by[k].at + ': ' + k + ', ' + by[k].meaning;
    return hit;
}
// A path the page sent is a USB drive only when it is one of the mounts under MEDIA_DIR; anything else
// is turned away so the open loopback port cannot aim an install at an arbitrary path.
function usbPathOk(p) {
    var want = path.resolve(String(p || ''));
    return usbStorages().some(function (d) { return path.resolve(d.path) === want; });
}
// Where an install's work files go (the download, the copies made on the way and the signed package).
// With a USB drive as the target they go on the drive, in a folder of TV-Store's own, so a TV whose
// storage is full can still install there; when the drive cannot be written, or without a drive, they
// go in the service's data folder as before. entry.workOnUsb says which, for the words of an error.
// With a drive as the target, a drive that cannot be written stops the install (driveOnlyGate): the
// drive is picked because the TV has no room, so nothing of the install is to land on the TV instead.
var USB_WORK = '.a2s-tvstore';
function usbWorkDir(drive) {
    var d = path.join(String(drive), USB_WORK);
    try {
        if (!fs.existsSync(d)) fs.mkdirSync(d);
        var t = path.join(d, '.write-' + Date.now());
        fs.writeFileSync(t, 'x'); fs.unlinkSync(t);
        return d;
    } catch (e) { log('usb: cannot write on ' + drive + ' (' + e.message + ')'); return null; }
}
function workDir(entry) {
    entry.workOnUsb = false;
    if (!entry.installPath || !usbWanted() || entry.self) return DATA_DIR;
    var d = usbWorkDir(entry.installPath);
    if (!d) { log('install: the USB drive cannot be written, so there is nowhere on it for the download and the signed copy'); return DATA_DIR; }
    entry.workOnUsb = true;
    log('install: the download and the signed copy go on the USB drive (' + d + '), not on the TV\'s own storage');
    return d;
}
// An app the TV's list did not show in time (a drive install TV-Store gave up on): looked for a while
// longer, every LATE_EVERY, so the log says when it did land after all. For the log only.
var LATE_FOR = parseInt(process.env.A2S_USB_LATE_MS || String(20 * 60 * 1000), 10), LATE_EVERY = parseInt(process.env.A2S_USB_LATE_EVERY_MS || '20000', 10);
var LATE = {};
function watchLate(id, name) {
    if (LATE[id] || LATE_FOR <= 0) return;
    var until = Date.now() + LATE_FOR, started = Date.now();
    LATE[id] = true;
    (function look() {
        var t = setTimeout(function () {
            was9013.listed(id, function (now) {
                var pm = platformApp(id);
                if (now.known && now.has) { delete LATE[id]; return log('install: ' + name + ' (' + id + ') showed up in the TV\'s list after all, ' + Math.round((Date.now() - started) / 1000) + ' s after TV-Store stopped waiting'); }
                if (Date.now() >= until) { delete LATE[id]; return log('install: ' + name + ' (' + id + ') never showed up in the TV\'s list, also not in the ' + Math.round(LATE_FOR / 60000) + ' minutes after' + (pm.known && pm.has ? '; the TV\'s package manager does have it' : '')); }
                look();
            });
        }, LATE_EVERY);
        if (t && t.unref) t.unref();
    })();
}
// After workDir(entry): the refusal for an install to a drive whose work files could not go on that
// drive, null when all is well or no drive was asked for.
function driveOnlyGate(entry) {
    if (!entry.installPath || !usbWanted() || entry.self) return null;
    // A .tpk on a drive needs a part that came with Tizen 5.0 (read from a 2018, a 2019 and a 2020
    // firmware, not seen on a TV). An older set would take the request
    // and hand the package to an installer that knows no USB drive.
    var tv = parseFloat(refusals.tizenVersionOf(entry));
    if (/\.tpk$/i.test(String(entry.file || '')) && tv > 0 && tv < 5) {
        log('install: a .tpk for the USB drive on Tizen ' + tv + ', which has no part for that; not pushing it');
        return coded('USB_FAILED', (entry.name || entry.file || 'The app') + ' was not installed: it is a .tpk, and a TV with Tizen ' + refusals.tizenVersionOf(entry) + ' cannot put a .tpk on a USB drive (that came with Tizen 5.0, the 2019 sets). To install it on the TV itself, choose TV storage on the app\'s page.');
    }
    if (entry.workOnUsb) return null;
    return coded('USB_FAILED', (entry.name || entry.file || 'The app') + ' was not installed: TV-Store cannot write on the USB drive, and with a drive picked nothing is put on the TV\'s own storage. '
        + 'Check that the drive is not write protected or full, or try a drive formatted as FAT32 or exFAT. To install on the TV itself, choose TV storage on the app\'s page.');
}
// The appType values tried for a .tpk on a USB drive, in order. It is 0, the same as a .wgt: a tester
// put a .tpk on a drive with it, and the TV's list gave the app's path on the drive. The earlier
// guesses 1 and 4 never took. A2S_WAS9013_TPK_TYPES overrides.
var TPK_TYPES = String(process.env.A2S_WAS9013_TPK_TYPES || '0').split(',').map(function (t) { return parseInt(t, 10); }).filter(function (t) { return t === t; });
// A full disk in plain words (#195): Node's own "ENOSPC: no space left on device, write" and sdbd's
// "sync FAIL: No space left on device" say nothing a person at the TV can act on.
var RUNNING = {}, SWEEPING = false;
// Whether a path the TV's list gives lies on one of the plugged-in drives.
function usbPlace(p, drives) {
    p = String(p || '');
    return !!p && (drives || usbStorages()).some(function (d) { return p === d.path || p.indexOf(d.path + '/') === 0; });
}
// The TV's package manager, asked from the service: whether it has appId, and where the app's shared
// folder is. { known, has, place }; known false where the service cannot ask (no tizen object, or the
// platform refuses). The TV's app list is another list: a native app can be in this one alone.
function platformApp(appId) {
    try {
        var a = tizen.application.getAppInfo(appId);   // eslint-disable-line no-undef
        var place = '';
        try { place = String(tizen.application.getAppSharedURI(appId) || '').replace(/^file:\/\//, ''); } catch (e) {}   // eslint-disable-line no-undef
        return { known: true, has: !!a, place: place || String((a && a.iconPath) || ''), pkg: String((a && a.packageId) || '') };
    } catch (e) {
        if (e && e.name === 'NotFoundError') return { known: true, has: false, place: '' };
        return { known: false, has: false, place: '', why: (e && (e.name || e.message)) || String(e) };
    }
}
// Ids the TV's own software ships under: never named as an app the TV's list leaves out.
function tvOwnId(id) { return /^(org\.tizen\.|com\.samsung\.|com\.sec\.|org\.volt\.|com\.samsungtv\.|samsung\.)/i.test(String(id || '')); }
// For the USB check: the apps the package manager has that the TV's list (listBody) does not name.
// cb(lines). One line when the service cannot ask.
function unlistedLines(listBody, cb) {
    var probe = platformApp(PKG + '.sdbservice');
    if (!probe.known) return cb(['the service cannot ask the TV\'s package manager (' + (probe.why || 'no answer') + ')']);
    try {
        tizen.application.getAppsInfo(function (infos) {   // eslint-disable-line no-undef
            var t = String(listBody || ''), out = [], n = 0;
            for (var i = 0; i < infos.length; i++) {
                var a = infos[i] || {};
                if (!a.id || tvOwnId(a.id) || tvOwnId(a.packageId) || /^\/usr\//.test(String(a.iconPath || ''))) continue;
                if (t.indexOf(a.id) >= 0 || (a.packageId && t.indexOf(a.packageId) >= 0)) continue;
                n++;
                if (out.length < 40) { var p = platformApp(a.id); out.push('the TV\'s package manager has ' + a.id + ' (' + (a.name || 'no name') + ', v' + (a.version || '?') + ') and the TV\'s list does not: ' + (p.place || 'no place given') + (usbPlace(p.place) ? ', on the USB drive' : '')); }
            }
            out.unshift('the TV\'s package manager has ' + infos.length + ' apps, ' + n + ' of them not in the TV\'s list (the TV\'s own left out)');
            cb(out);
        }, function (e) { cb(['the TV\'s package manager did not give its apps (' + ((e && (e.name || e.message)) || e) + ')']); });
    } catch (e) { cb(['the TV\'s package manager did not give its apps (' + ((e && (e.name || e.message)) || e) + ')']); }
}
// After an answer nobody could check (the app was on the TV already): ask the TV's list where the app
// is now and put it in the log, so a report shows whether the drive has it. The log only.
function usbWhereNow(id, name) {
    var t = setTimeout(function () {
        was9013.getAppList(function (err, status, b) {
            if (err) return log('install: 9013, where ' + name + ' is now: the TV\'s list did not answer (' + err.message + ')');
            var hit = was9013.places(b).filter(function (a) { return a.id === id; })[0];
            log('install: 9013, where ' + name + ' is now: ' + (hit ? (hit.path || 'no path given') + (usbPlace(hit.path) ? ', on the USB drive' : ', not on the USB drive') : 'not in the TV\'s list'));
        });
    }, 8000);
    if (t && t.unref) t.unref();
}
// ---- the staging folder --------------------------------------------------------------------------
// A package is pushed into STAGING for the TV's installer to read. A push that fails halfway (the
// TV's storage ran out) left its partial file there, and so did a service that was stopped
// mid-install: on a TV that is nearly full that is what takes the last room, and every install
// after it is turned away with [116], the ones for a USB drive included. So: a failed push removes
// what it wrote, and leftovers are cleared before an install and by the USB check.
// A file younger than STAGING_KEEP_MS is left alone: a phone or PC may be pushing it right now.
var STAGING_KEEP_MS = 15 * 60 * 1000;
function mb(n) { return (Math.round(n / 104857.6) / 10) + ' MB'; }
function removeStaged(remote, why) {
    var size = null;
    try { size = fs.statSync(remote).size; } catch (e) { return; }
    try { fs.unlinkSync(remote); log('install: ' + why + ', so the part that was written (' + mb(size) + ') is removed from the staging folder'); }
    catch (e) { log('install: ' + why + '; the part that was written (' + mb(size) + ') stays in the staging folder, this TV does not let TV-Store remove it (' + (e.code || e.message) + ')'); }
}
// cb-less and never throws; returns { found, removed, bytes, kept } for the log and the tests.
function clearStaging(dir, now, except) {
    var out = { found: 0, removed: 0, bytes: 0, kept: [] }, names;
    try { names = fs.readdirSync(dir); } catch (e) { return out; }
    names.forEach(function (n) {
        if (!/\.(wgt|tpk)$/i.test(n) || (except && except[n])) return;
        var f = path.join(dir, n), st;
        try { st = fs.statSync(f); } catch (e) { return; }
        if (!st.isFile() || now - st.mtime.getTime() < STAGING_KEEP_MS) return;
        out.found++;
        try { fs.unlinkSync(f); out.removed++; out.bytes += st.size; } catch (e) { out.kept.push(n + ' (' + mb(st.size) + ', ' + (e.code || e.message) + ')'); }
    });
    if (out.found) log('install: the staging folder held ' + out.found + ' package(s) left from earlier installs; removed ' + out.removed + ' (' + mb(out.bytes) + ')' + (out.kept.length ? ', this TV does not let TV-Store remove: ' + out.kept.join(', ') : ''));
    return out;
}
// What the screen read from the TV about its storage (tizen.systeminfo STORAGE), as one log line.
// For the log only: which of these numbers the installer and the staging folder go by is not known,
// so nothing is decided on them.
function storageLine(list) {
    if (!Array.isArray(list) || !list.length) return '';
    return list.slice(0, 8).map(function (u) {
        var t = String((u && u.type) || '?').slice(0, 20), a = u ? u.available : null, c = u ? u.capacity : null;
        return t + ' ' + (typeof a === 'number' && isFinite(a) ? mb(a) + ' free' : 'free space unknown') + (typeof c === 'number' && isFinite(c) && c > 0 ? ' of ' + mb(c) : '');
    }).join('; ');
}

function spaceError(err, entry) {
    var said = refusals.space(err, { name: entry && (entry.name || entry.file || entry.packageId), onUsb: !!(entry && entry.workOnUsb), driveOffered: usbWanted() && usbStorages().length > 0, driveFailed: !!(entry && entry.usbFailed) });
    return said ? coded(said.code, said.message) : err;
}
// Read once: whether the binary is there, whether this service may run it and how this Node starts
// a process cannot change while the service runs, and the page polls /ping all the time.
var WASCMD = wascmd.status();
// The marker left behind by a run that died inside wascmd, as the time that run started it.
var WASCMD_DIED = null;
try { if (WASCMD_MARK && fs.existsSync(WASCMD_MARK)) WASCMD_DIED = fs.readFileSync(WASCMD_MARK, 'utf8').trim() || 'unknown time'; } catch (e) {}

// TV-Store updating itself (#41, experiment; selfupdate.js has the why). OWN_PKG is this package's
// id (A2S_PACKAGE_ID stands in for it in a test). SELF_UPDATE is the marker a run left behind when
// it sent its own update: { from, to, at, certificate, file, lines }, until the page has shown the
// outcome and said so (POST /selfupdate/ack). The lines of the run that sent it come from the
// previous log, copied into the marker on the first start after it, so a second restart keeps them.
var OWN_PKG = process.env.A2S_PACKAGE_ID || PKG;
var SELF_MARK = DATA_DIR ? path.join(DATA_DIR, '.a2s-self-update.json') : null;
var SELF_UPDATE = null;
// At start, and again when a port that was taken comes free: the service that held it may have
// acknowledged the marker read here and sent the next update since, and a marker kept from the
// start then named an update that was long dealt with (#41: "sent an update to v0.3.45 and now
// runs v0.3.48").
function readSelfMark() {
    SELF_UPDATE = null;
    try { if (SELF_MARK && fs.existsSync(SELF_MARK)) SELF_UPDATE = JSON.parse(fs.readFileSync(SELF_MARK, 'utf8')); } catch (e) { SELF_UPDATE = { at: '', lines: ['the marker could not be read: ' + e.message] }; }
    if (SELF_UPDATE && !Array.isArray(SELF_UPDATE.lines)) {
        var prevLog = ''; try { prevLog = fs.readFileSync(LOG_PREV, 'utf8'); } catch (e) {}
        SELF_UPDATE.lines = selfupdate.linesSince(prevLog, new Date(Date.parse(SELF_UPDATE.at) - 10 * 60 * 1000).toISOString(), 40);
        try { fs.writeFileSync(SELF_MARK, JSON.stringify(SELF_UPDATE)); } catch (e) {}
    }
}
readSelfMark();
// In memory as well as on disk: a service the installer leaves running (below) answers /ping with
// this marker, not with one an earlier update left unacknowledged.
function writeSelfMark(entry) {
    var m = selfupdate.marker(entry, new Date().toISOString());
    SELF_UPDATE = m;
    try { fs.writeFileSync(SELF_MARK, JSON.stringify(m)); } catch (e) { log('self-update: could not write the marker: ' + e.message); }
}
// The installer answered and this service still runs. A TV with node v18 did exactly that (#41):
// the service of the replaced copy kept port 8077, the new copy's service could not listen, and
// the new page talked to the old service. So this one lets go of its ports once the answer is out,
// and the new one keeps trying until it has them (listen, at the end of this file). The process is
// not ended by hand, since on newer TVs it may not be this service's alone; where it is, it ends
// by itself with nothing left to listen on. The lines go into the marker here,
// since the new service moves the log aside while this one may still write to it.
var HANDED_OVER = false, HAND_OVER_MS = 2000;
function selfSurvived() {
    if (SELF_UPDATE) {
        SELF_UPDATE.lines = LOGS.slice(-40);
        try { fs.writeFileSync(SELF_MARK, JSON.stringify(SELF_UPDATE)); } catch (e) {}
    }
    (function end() {
        setTimeout(function () {
            if (busy()) return end();     // the round that updated TV-Store still has other apps to do
            handOver('self-update: this service belongs to the copy that was replaced');
            exitSelf();
        }, HAND_OVER_MS);
    })();
}
function handOver(why) {
    if (HANDED_OVER) return;
    log(why + '; it lets go of port ' + PORT + ' and the relay, so the service that started last can have them');
    HANDED_OVER = true;
    try { SERVER.close(); } catch (e) {}
    SOCKETS.slice().forEach(function (s) { try { s.destroy(); } catch (e) {} });
    try { relay.stop(); } catch (e) {}
}
// A newer TV (seen on a 2026 set, Tizen 10) keeps a service running through an update of its
// package, and its process and code with it. Asked to start the service again, it only calls
// onRequest of the old code, so the new code did not run, and an old service that had let go of its
// port left TV-Store with "The TV-Store service did not start" until the TV lost power. stop() of
// wrt:service is refused there. What works is what Samsung's guide has a service do: end itself
// with exit(). The next start then loads the code that is on the TV.
// Only where the TV says that this is TV-Store's service: its process can hold other apps' too.
function ownApp() {
    try {
        var app = tizen.application.getCurrentApplication();   // eslint-disable-line no-undef
        return app && app.appInfo && app.appInfo.id === PKG + '.sdbservice' ? app : null;
    } catch (e) { return null; }
}
var ENDED = false;
function exitSelf() {
    var app = ENDED ? null : ownApp();
    if (!app) return false;
    ENDED = true;                       // once: after it the same process may hold the new service
    log('service: ends itself, so the next start runs the code that is on the TV');
    try { app.exit(); return true; } catch (e) { log('service: could not end itself: ' + e.message); return false; }
}
function busy() { return INSTALLS > 0 || SDB_ACTIVE > 0 || AUTO_BUSY || UPLOAD_BUSY; }
// Whether the service file on the TV is another one than this code was loaded from: an update
// that this service did not install itself, as from Apps2Samsung. Read again only when its date or
// size changed, since the page asks /ping all the time. A2S_SERVICE_FILE stands in for a test.
var SELF_FILE = process.env.A2S_SERVICE_FILE || (typeof __filename === 'string' ? __filename : '/opt/usr/apps/' + PKG + '/res/wgt/service/index.js');
var SELF_STAT = '', SELF_HASH = '', SELF_OLD = false;
function selfStat() { var t = fs.statSync(SELF_FILE); return t.mtime.getTime() + ':' + t.size; }
function selfHash() { return crypto.createHash('sha256').update(fs.readFileSync(SELF_FILE)).digest('hex'); }
try { SELF_STAT = selfStat(); SELF_HASH = selfHash(); } catch (e) { log('service: cannot read its own file, so it will not notice an update: ' + e.message); }
function replacedOnDisk() {
    if (!SELF_HASH) return false;
    try { var s = selfStat(); if (s !== SELF_STAT) { SELF_OLD = selfHash() !== SELF_HASH; SELF_STAT = s; } } catch (e) {}   // in the middle of an install: asked again
    return SELF_OLD;
}
// Started again by the TV after it let go of its port: this is not the service that should run.
// Where it cannot end itself, or did and is still here, it takes the port back, unless another
// service has it.
var RECLAIMING = false;
function startedAgain() {
    if (!HANDED_OVER || RECLAIMING || exitSelf()) return;
    RECLAIMING = true;
    listen();
}
// A service that finds the port taken asks the one that holds it to let go (POST /handover with
// its own token), and the holder does when the asker is the service that started last. That is
// the one whose token is in the token file, which every service writes at its start and the page
// reads: a page talks to whichever service has the port, with the token of the one that started
// last, so with an older service on the port every call that needs the token was refused (the
// plan for updates while closed, the backup page) until the TV restarted. Seen on a TV with
// node v18 (#41): after an update of TV-Store a service of the replaced copy that had been
// waiting took the port, and the new copy's service waited for good. Not while this one is in
// the middle of an install; the asker tries again.
var INSTALLS = 0;
function takeHandOver(b) {
    var theirs = b && typeof b.token === 'string' ? b.token : '', onDisk = '';
    try { onDisk = TOKEN_FILE ? fs.readFileSync(TOKEN_FILE, 'utf8').trim() : ''; } catch (e) {}
    if (!theirs || theirs === UPLOAD_TOKEN || theirs !== onDisk) return { ok: false, error: 'only the TV-Store service that started last may ask for the port' };
    if (busy()) return { ok: false, code: 'BUSY', error: 'this service is in the middle of an install' };
    setTimeout(function () { handOver('service: a TV-Store service that started later asked for the port'); }, 200);
    return { ok: true };
}
var ASKED = '';
function askHandOver() {
    var data = JSON.stringify({ token: UPLOAD_TOKEN });
    var req = http.request({ host: '127.0.0.1', port: PORT, path: '/handover', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, function (res) {
        var t = ''; res.on('data', function (d) { t += d; });
        res.on('end', function () {
            var j = null; try { j = JSON.parse(t); } catch (e) {}
            var said = j && j.ok ? 'it lets go' : j && j.code === 'BUSY' ? 'it is in the middle of an install; asking again' : res.statusCode === 404 ? 'it is an older TV-Store that does not know the question and keeps the port until the TV restarts' : 'it keeps the port' + (j && j.error ? ' (' + j.error + ')' : '');
            if (said !== ASKED) { ASKED = said; log('service: asked the service on port ' + PORT + ' to let go: ' + said); }
        });
    });
    req.on('error', function () {});
    req.setTimeout(3000, function () { req.abort(); });
    req.end(data);
}
function clearSelfMark() { SELF_UPDATE = null; unlinkQuiet(SELF_MARK); }
// The running copy's author-signature.xml, next to the service folder in the installed package
// (A2S_OWN_SIGNATURE stands in for it in a test): which certificate installed this copy.
var OWN_SIGNATURE = process.env.A2S_OWN_SIGNATURE || (typeof __dirname === 'string' ? path.resolve(__dirname, '..', 'author-signature.xml') : null);
function ownAuthors() {
    try { return selfupdate.authors(fs.readFileSync(OWN_SIGNATURE, 'utf8')); }
    catch (e) { log('self-update: could not read which certificate installed this copy (' + e.message + ')'); return []; }
}
function unlinkQuiet(f) { if (f) { try { fs.unlinkSync(f); } catch (e) {} } }
// An install of TV-Store's own package: refused unless the page asked for it (the Settings switch),
// and never as a replace. Marks the entry so the rest of the pipeline keeps to sdbd.
function selfGate(entry) {
    entry.self = selfupdate.isOwn(entry, OWN_PKG);
    if (!entry.self) return null;
    var r = selfupdate.refusal(entry);
    if (r) { log('install: ' + (entry.file || OWN_PKG) + ' is TV-Store itself; not installing it: ' + r.code); return coded(r.code, r.message); }
    log('self-update: installing TV-Store ' + (entry.toVersion ? 'v' + entry.toVersion + ' ' : '') + 'over itself' + (entry.fromVersion ? ' (this is v' + entry.fromVersion + ')' : '') + ', through sdbd only');
    return null;
}
function saveInstallerCfg() {
    if (!INSTALLER_FILE) return;
    try { fs.writeFileSync(INSTALLER_FILE, JSON.stringify(INSTALLER_CFG)); }
    catch (e) { log('installer: cannot save settings: ' + e.message); }
}
function installerMode() { return INSTALLER_ENV || INSTALLER_CFG.mode; }
// Whether an install goes to wascmd first: the switch on (auto), the binary runnable, nothing learned against it.
function wascmdWanted() { return installerMode() === 'auto' && WASCMD.available && !INSTALLER_CFG.off; }
function installerStatus() { return { mode: installerMode(), env: INSTALLER_ENV, wascmd: WASCMD, off: INSTALLER_CFG.off, last: INSTALLER_LAST }; }
// The marker around a run of wascmd: on before anything is started, off once it answered. A process
// that dies in between leaves the file, and the next start reads it as that.
function markWascmd(on) {
    if (!WASCMD_MARK) return;
    try { if (on) fs.writeFileSync(WASCMD_MARK, new Date().toISOString()); else fs.unlinkSync(WASCMD_MARK); } catch (e) {}
}
// wascmd is not to be tried again on this TV, with why: said in the log, kept for later starts.
function wascmdOff(why) {
    if (INSTALLER_CFG.off) return;
    INSTALLER_CFG.off = { why: why, at: new Date().toISOString() };
    saveInstallerCfg();
    markWascmd(false);
    log('installer: ' + why + '; sdbd only from now on (turn the switch in Settings off and on again to let the TV\'s own installer try once more)');
}
// The log's line about the installer, at start and when Settings changes it.
function installerLine() {
    var w = WASCMD;
    if (INSTALLER_ENV === 'sdb') return 'sdbd only (A2S_INSTALLER=sdb)';
    if (!INSTALLER_ENV && INSTALLER_CFG.mode === 'sdb') return 'sdbd (the TV\'s own installer, wascmd, is off, as it is by default; the switch in Settings turns it on)';
    if (INSTALLER_CFG.off) return 'sdbd only (' + INSTALLER_CFG.off.why + ', since ' + INSTALLER_CFG.off.at + ')';
    if (w.available) return 'wascmd first (' + w.path + ' via ' + w.spawn + '), sdbd as the fallback; nothing is started before the first install';
    if (!w.present) return 'sdbd (' + w.path + ' is not there)';
    if (w.denied) return 'sdbd (' + w.path + ' is there, but this service may not run it: ' + w.denied + ')';
    return 'sdbd (this Node can start no process)';
}
// A /settings installer block checked before anything is applied: an error string, or null.
function installerSettingsProblem(i) {
    if (!i || typeof i !== 'object' || Array.isArray(i)) return 'installer must be an object { mode }';
    if (i.mode !== 'auto' && i.mode !== 'sdb') return 'installer.mode must be auto or sdb';
    return null;
}
// Apply { mode } from Settings (already validated): persist; 'auto' also forgets what was learned.
function applyInstallerSettings(i) {
    INSTALLER_CFG.mode = i.mode;
    if (i.mode === 'auto') { INSTALLER_CFG.off = null; INSTALLER_CFG.optIn = true; markWascmd(false); }
    else delete INSTALLER_CFG.optIn;
    saveInstallerCfg();
    log('installer: ' + (i.mode === 'sdb' ? 'the TV\'s own installer is off again (the switch in Settings): ' : 'the TV\'s own installer is on (the switch in Settings): ') + installerLine());
}
// What wascmd prints without arguments: its flags, which no document gives (the uninstall one in
// particular), so a real set's log is where they get read from. Once, before the first install.
var WASCMD_USAGE_LOGGED = false;
function wascmdUsageOnce(cb) {
    if (WASCMD_USAGE_LOGGED) return cb();
    WASCMD_USAGE_LOGGED = true;
    wascmd.usage(function (err, out) {
        var said = String(out || '').replace(/\s+/g, ' ').trim();
        log('installer: wascmd without arguments says: ' + (said ? said.slice(0, 400) : err ? err.message : 'nothing'));
        cb();
    });
}

// The on-TV sdb relay (TV-Store#52): a TCP proxy from a LAN port to the TV's own sdbd over loopback,
// so clients connect without re-entering Developer Mode's Host PC IP (set it to 127.0.0.1 once). Any
// LAN client that reaches the port can push and install; an optional allow list pins it to specific
// client IPs. The config lives next to the other settings.
// On by default where it is needed: until the switch in Settings was used (chosen), the relay turns
// itself on once this TV's sdbd takes a connection on 127.0.0.1, which it only does when Developer
// Mode's Host PC IP is 127.0.0.1 (see sdbhosts.js). Then no phone or PC reaches sdbd any other way,
// so without the relay nothing could arm TV-Store or install from Apps2Samsung. Checked once at start
// (a changed Host PC IP needs a TV restart, which restarts the service) and on every install over
// loopback. A file written before 0.3.28 came from the switch, so it counts as a choice.
var RELAY_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-relay.json') : null;
var RELAY_CFG = { enabled: false, port: RELAY_PORT, allow: [], chosen: false };
var RELAY_AUTO = null;     // why the relay turned itself on, while it is on that way
try {
    if (RELAY_FILE) {
        var rc = JSON.parse(fs.readFileSync(RELAY_FILE, 'utf8'));
        if (rc && typeof rc === 'object') {
            RELAY_CFG.chosen = rc.chosen === undefined ? true : !!rc.chosen;
            RELAY_CFG.enabled = RELAY_CFG.chosen && !!rc.enabled;
            RELAY_CFG.port = parseRelayPort(rc.port, RELAY_PORT);
            RELAY_CFG.allow = relayMod.normList(rc.allow);
        }
    }
} catch (e) {}
// The phones and PCs that came by in this run, through the relay or with a browser, newest first:
// what Settings lists so the allow list can be made with the remote, without typing an address.
// refused: the allow list kept the last visit out. Kept in memory only; the allow list itself is saved.
var SEEN = [], SEEN_MAX = 8;
function noteClient(ip, via, allowed) {
    if (!ip) return;
    for (var i = 0; i < SEEN.length; i++) if (SEEN[i].ip === ip) { SEEN.splice(i, 1); break; }
    SEEN.unshift({ ip: ip, at: new Date().toISOString(), via: via, refused: !allowed });
    if (SEEN.length > SEEN_MAX) SEEN.length = SEEN_MAX;
}
var relay = new relayMod.Relay({ sdbPort: SDB_PORT, allow: RELAY_CFG.allow, log: log, onClient: function (ip, allowed) { noteClient(ip, 'relay', allowed); } });
relay.inUse = function () { return SDB_ACTIVE > 0 ? 'TV-Store itself is installing an app' : ''; };
function saveRelayCfg() {
    if (!RELAY_FILE) return;
    // Turned on by itself is not saved as on: the next start checks Host PC IP again.
    var c = { enabled: RELAY_CFG.chosen && RELAY_CFG.enabled, port: RELAY_CFG.port, allow: RELAY_CFG.allow, chosen: RELAY_CFG.chosen };
    try { fs.writeFileSync(RELAY_FILE, JSON.stringify(c)); }
    catch (e) { log('relay: cannot save settings: ' + e.message); }
}
// sdbd took a direct connection on 127.0.0.1, so Host PC IP is 127.0.0.1: the relay goes on, unless
// the switch in Settings decided. A port another app holds (Vetro's tunnel, #90) leaves it off again.
function relayLoopbackSeen() {
    if (RELAY_CFG.chosen || RELAY_CFG.enabled) return;
    RELAY_CFG.enabled = true;
    RELAY_AUTO = 'Host PC IP is 127.0.0.1';
    log('relay: on by default on port ' + RELAY_CFG.port + ': this TV\'s sdbd takes connections on 127.0.0.1 (Host PC IP is 127.0.0.1), so phones and PCs reach it only through the relay; the switch in Settings turns it off');
    startRelay(function (err) {
        if (!err || RELAY_CFG.chosen) return;
        RELAY_CFG.enabled = false; RELAY_AUTO = null;
        log('relay: stays off, since it could not start');
    });
}
// At start, before anyone needs it: one handshake with sdbd on 127.0.0.1, closed straight away.
// One that fails is asked again (0.3.53): the TV starts this service by itself (on-boot), and one
// second after that a 2022 set's sdbd closed the connection (ECONNRESET) although Host PC IP was
// 127.0.0.1. The relay then stayed off for the whole run, and no phone could reach the TV until
// it started again. So: again after PROBE_WAITS, and after that whenever the TV-Store screen
// (/ping) or a phone or PC (GET /relay) asks, at most once per PROBE_GAP. A set whose Host PC IP
// is another address turns each of these away the same way, which costs one connection.
// A2S_PROBE_RETRY (ms, every wait) and A2S_PROBE_GAP (ms) shorten them for the tests.
var PROBE_WAITS = [5000, 15000, 30000, 60000, 120000], PROBE_STEP = envMs('A2S_PROBE_RETRY', 0), PROBE_GAP = envMs('A2S_PROBE_GAP', 30000);
var PROBE = { busy: false, last: 0, tries: 0, said: false };
function probeLater() {
    if (PROBE.tries >= PROBE_WAITS.length) return;
    var t = setTimeout(probeLoopback, PROBE_STEP || PROBE_WAITS[PROBE.tries]);
    PROBE.tries++;
    if (t.unref) t.unref();
}
// asked: the screen or a phone asked, so this one is not a step of the waits after the start.
function probeLoopback(asked) {
    if (HANDED_OVER) return;
    // With the relay already decided there is still the TV's DUID to read, once (see learnDuid).
    var decided = RELAY_CFG.chosen || RELAY_CFG.enabled;
    if (decided && DUID) return;
    if (PROBE.busy) return;
    // TV-Store is installing: sdbd takes one connection at a time, and an install over loopback
    // turns the relay on itself (connectSdb).
    if (SDB_ACTIVE > 0) { if (asked !== true && !decided) probeLater(); return; }
    PROBE.busy = true; PROBE.last = Date.now();
    var t = { host: sdbhosts.LOOPBACK, port: SDB_PORT, tunnel: false }, c = new sdb.SdbClient(t.host, t.port);
    c.connect(function (err) {
        if (!err) { if (!SDB_WORKED) SDB_WORKED = t; return learnDuid(c, function () { c.end(); PROBE.busy = false; if (!RELAY_CFG.chosen && !RELAY_CFG.enabled) relayLoopbackSeen(); }); }
        c.end();
        PROBE.busy = false;
        if (decided || RELAY_CFG.chosen || RELAY_CFG.enabled) return;
        if (!PROBE.said) {
            PROBE.said = true;
            log('relay: off: sdbd does not take a connection on 127.0.0.1 (' + (err.code || err.message) + '), so Host PC IP is not 127.0.0.1, Developer Mode is off, or sdbd is not up yet (right after the TV starts); TV-Store asks again for a few minutes, and after that when its screen opens or Apps2Samsung asks; the switch in Settings turns the relay on');
        }
        if (asked !== true) probeLater();
    });
}
// The screen (/ping) or a phone or PC (GET /relay) asks while the relay is off by default: sdbd is
// asked again, since the answer at start may have come too early. Not before the probe at start.
function probeOnAsk() {
    if (RELAY_CFG.chosen || RELAY_CFG.enabled || !PROBE.last || Date.now() - PROBE.last < PROBE_GAP) return;
    probeLoopback(true);
}
function startRelay(cb) {
    if (HANDED_OVER) { if (cb) cb(new Error('this service let go of its ports')); return; }
    relay.setAllow(RELAY_CFG.allow);
    relay.start(RELAY_CFG.port, function (err) {
        if (err) log('relay: not started: ' + err.message + (/EADDRINUSE/.test(err.message) ? '; another app on this TV has the port (Vetro\u2019s sdb tunnel uses ' + TUNNEL_PORT + '), and TV-Store installs through that app\u2019s tunnel when it holds sdbd, with Vetro\u2019s \u201cAllow SDB from the local network\u201d on' : ''));
        if (cb) cb(err);
    });
}
function relayStatus() {
    var s = relay.status();
    s.enabled = RELAY_CFG.enabled;
    s.configuredPort = RELAY_CFG.port;
    s.chosen = RELAY_CFG.chosen;      // false: the default decides (on when Host PC IP is 127.0.0.1)
    s.auto = RELAY_AUTO;              // why it turned itself on, or null
    s.seen = SEEN.slice();            // who came by in this run, for the allow list in Settings
    return s;
}
// The relay's state for a phone or PC on the LAN (GET /relay, TV-Store#58): whether it is on and
// listening, the port, and why the last connection through it failed, so Apps2Samsung can show that
// instead of "connection reset". Without the allow list; the TV's own page gets everything via /ping.
function relayPublic() {
    var s = relayStatus();
    return { enabled: s.enabled, auto: s.auto, listening: s.listening, port: s.port, configuredPort: s.configuredPort, sessions: s.sessions,
             served: s.served, failures: s.failures, lastFailure: s.lastFailure, error: s.error };
}
// Apply { enabled?, port?, allow? } from Settings (already validated): persist, then make the listener
// match. The listener is only restarted when enabled or the port changed, since a restart drops every
// live session (a PC mid-install through the relay); the allow list is read per connection, so it
// takes effect without one. Saving the same settings again while enabled retries a failed bind.
// cb(status) runs once the listener is up or has failed, so the answer says which.
function applyRelaySettings(r, cb) {
    var was = { enabled: RELAY_CFG.enabled, port: RELAY_CFG.port };
    if (typeof r.enabled === 'boolean') { RELAY_CFG.enabled = r.enabled; RELAY_CFG.chosen = true; RELAY_AUTO = null; }
    if (r.port !== undefined) RELAY_CFG.port = r.port;
    if (r.allow !== undefined) RELAY_CFG.allow = relayMod.normList(r.allow);
    saveRelayCfg();
    relay.setAllow(RELAY_CFG.allow);
    var changed = RELAY_CFG.enabled !== was.enabled || RELAY_CFG.port !== was.port;
    if (changed) {
        relay.stop();
        log('relay: ' + (RELAY_CFG.enabled ? 'enabled on port ' + RELAY_CFG.port : 'disabled'));
    }
    if (r.allow !== undefined) log('relay: allow ' + (RELAY_CFG.allow.length ? RELAY_CFG.allow.join(', ') : 'any LAN client'));
    if (RELAY_CFG.enabled) return startRelay(function () { cb(relayStatus()); });
    cb(relayStatus());
}
// A /settings relay block checked before anything is applied: an error string, or null when it is
// fine; a port given as a string is turned into the number.
function relaySettingsProblem(r) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return 'relay must be an object { enabled, port, allow }';
    if (r.enabled !== undefined && typeof r.enabled !== 'boolean') return 'relay.enabled must be true or false';
    if (r.port !== undefined) {
        var n = typeof r.port === 'number' ? r.port : parseInt(String(r.port), 10);
        var why = relayPortProblem(n);
        if (why) return why;
        r.port = n;
    }
    if (r.allow !== undefined && r.allow !== null && typeof r.allow !== 'string' && !Array.isArray(r.allow)) return 'relay.allow must be a list of IPs or a comma string';
    return null;
}
// Uploads (#30): a .wgt or .tpk that anyone in the network sends to http://<TV IP>:8077/upload
// waits here, one at a time, until the person at the TV presses Install or Discard on the
// TV-Store screen. Only that screen can start the install: it sends the token below, which the
// service writes into the package's private data folder at start, where only TV-Store's own page
// can read it. Other apps on the TV reach this port too, and none of them gets an upload signed
// with the user's certificate that way. The page is open to the LAN like the log; the file is
// capped, checked to be a Tizen package, and shown on the TV with where it came from.
var UPLOAD = null;             // { id, name, size, sha256, from, at, ids, path }, the file at path
var UPLOAD_BUSY = false;       // its install is running: no replacing or discarding meanwhile
var UPLOAD_MAX = 400 * 1024 * 1024;
var UPLOAD_FILE = DATA_DIR ? path.join(DATA_DIR, 'upload.pkg') : null;
var UPLOAD_TOKEN = crypto.randomBytes(24).toString('hex');
var TOKEN_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-upload-token') : null;
function writeToken() { try { if (TOKEN_FILE) fs.writeFileSync(TOKEN_FILE, UPLOAD_TOKEN); } catch (e) { log('upload: cannot write the token file: ' + e.message); } }
writeToken();
if (UPLOAD_FILE) { try { fs.unlinkSync(UPLOAD_FILE); } catch (e) {} }     // a previous run's leftover
function unlink(f) { try { fs.unlinkSync(f); } catch (e) {} }
function publicUpload() { return UPLOAD ? { id: UPLOAD.id, name: UPLOAD.name, size: UPLOAD.size, sha256: UPLOAD.sha256, from: UPLOAD.from, at: UPLOAD.at, ids: UPLOAD.ids, usb: UPLOAD.usb === true, auto: UPLOAD.auto === true } : null; }
// How the last file sent in fared, for the phone or PC that sent it (GET /upload/result?id=):
// { id, state: waiting|installing|done|failed, target: usb|internal|null, confirmed, error }.
var UPLOAD_RESULT = null;
// &install=1 with &usb=1 (Apps2Samsung#1275): install it on the USB drive right away, with nobody at
// the remote. Who may: whoever may install from a browser (the LAN, or the devices picked under
// "Devices that may connect"), and only with the USB experiment switched on at the TV, a drive
// plugged in (a .tpk too since 0.3.61, as an experiment). Anything else leaves the file waiting for OK on the screen, and says why.
function autoWhy(req, name) {
    if (!usbWanted()) return 'usb-off';
    if (!/\.(wgt|tpk)$/i.test(name)) return 'not-a-wgt';   // an .apk too: it only goes through an installer plugin
    if (!usbStorages().length) return 'no-drive';
    if (!fromThisTv(req) && (!lanHost(req) || !browserAllowed(req))) return 'not-allowed';
    return null;
}

// An Android app that was sent in (0.3.81): TV-Store reads nothing from it but that it is one, a zip
// with an AndroidManifest.xml. What it is called and which package it becomes is the installer's to say.
function readApk(file, cb) {
    var entries;
    try { entries = zip.readCentral(file); } catch (e) { return cb(new Error('that is not an Android app: the file is not a zip (' + e.message + ')')); }
    if (!entries.some(function (e) { return e.name === 'AndroidManifest.xml'; })) return cb(new Error('that is not an Android app: it has no AndroidManifest.xml'));
    cb(null, { kind: 'apk', appId: '', packageId: '', version: '', name: '', requiredVersion: '', partner: false });
}
// PUT /upload?name=<file> with the package as the body, from a browser on the upload page.
// &usb=1 (#195, Apps2Samsung#1275) is a wish from the phone or PC that sent it: the question on the TV
// then stands on the USB drive. It decides nothing: the person at the TV still picks and presses Install,
// and the wish means something only with the experiment on and a drive plugged in. The answer says
// which of those hold, so the sender can tell its user what the TV will offer.
function receiveUpload(req, res) {
    var uq = url.parse(req.url, true).query, usbWish = /^(1|true|yes)$/i.test(String(uq.usb || '')), nowWish = usbWish && /^(1|true|yes)$/i.test(String(uq.install || ''));
    var name = String(uq.name || '').replace(/^.*[\\\/]/, '').replace(/[^A-Za-z0-9._ -]/g, '_').trim();
    var from = relayMod.peerIp(req.socket);
    function refuse(code, why) { req.resume(); json(res, code, { ok: false, error: why }); }
    var isApk = /\.apk$/i.test(name);
    if (isApk && !iplugApk()) return refuse(400, 'this TV has no installer turned on that takes Android apps (.apk): send a .wgt or .tpk file, or turn such an installer on under Settings, Plugins on the TV');
    if (!isApk && !/\.(wgt|tpk)$/i.test(name)) return refuse(400, iplugApk() ? 'send a .wgt, .tpk or .apk file' : 'send a .wgt or .tpk file');
    if (!UPLOAD_FILE) return refuse(500, 'the service has no folder it can write to');
    if (UPLOAD_BUSY) return refuse(409, 'the TV is installing the previous file; try again in a minute');
    var declared = parseInt(req.headers['content-length'] || '0', 10);
    if (declared > UPLOAD_MAX) return refuse(413, 'too big: at most ' + Math.round(UPLOAD_MAX / 1048576) + ' MB');
    // Asked for on a USB drive, with the experiment on and a drive in: the file waits on the drive, so
    // a TV whose storage is full can still take it in.
    var drive = usbWish && usbWanted() ? usbStorages()[0] : null, driveDir = drive ? usbWorkDir(drive.path) : null;
    var keep = driveDir ? path.join(driveDir, 'upload.pkg') : UPLOAD_FILE;
    var tmp = keep + '.part', out = fs.createWriteStream(tmp), h = crypto.createHash('sha256'), size = 0, done = false;
    function fin(code, obj) { if (done) return; done = true; if (!obj.ok) { try { out.destroy(); } catch (e) {} unlink(tmp); log('upload: refused ' + name + ' from ' + from + ': ' + obj.error); } json(res, code, obj); }
    log('upload: receiving ' + name + ' from ' + from + (declared ? ', ' + declared + ' bytes' : ''));
    req.on('data', function (d) {
        if (done) return;
        size += d.length; h.update(d);
        if (size > UPLOAD_MAX) { fin(413, { ok: false, error: 'too big: at most ' + Math.round(UPLOAD_MAX / 1048576) + ' MB' }); req.destroy(); }
    });
    req.on('error', function (e) { fin(400, { ok: false, error: 'the upload broke off: ' + e.message }); });
    out.on('error', function (e) { fin(e.code === 'ENOSPC' ? 507 : 500, { ok: false, error: e.code === 'ENOSPC' ? (driveDir ? 'the USB drive in the TV is full' : 'the TV\'s own storage is full: remove an app or two on the TV and send it again') : 'could not store the file: ' + e.message }); });
    out.on('finish', function () {
        if (done) return;
        if (!size) return fin(400, { ok: false, error: 'the file is empty' });
        (isApk ? readApk : manifest.read)(tmp, function (err, ids) {
            if (err) return fin(400, { ok: false, error: err.message });
            if (isApk) ids.name = name.replace(/\.apk$/i, '');
            if (UPLOAD && UPLOAD.path && UPLOAD.path !== keep) unlink(UPLOAD.path);     // the file this one replaces
            try { fs.renameSync(tmp, keep); } catch (e) { return fin(500, { ok: false, error: 'could not store the file: ' + e.message }); }
            UPLOAD = { id: crypto.randomBytes(8).toString('hex'), name: name, size: size, sha256: h.digest('hex'), from: from, at: new Date().toISOString(), ids: ids, usb: usbWish, path: keep };
            if (driveDir) log('upload: kept on the USB drive (' + keep + '), not on the TV\'s own storage');
            var why = nowWish ? autoWhy(req, name) : null;
            UPLOAD.auto = nowWish && !why;
            UPLOAD_RESULT = { id: UPLOAD.id, state: 'waiting', target: null, confirmed: null, error: null };
            if (nowWish) log('upload: ' + from + ' asked to install it on a USB drive right away: ' + (why ? 'no (' + why + '), it waits for OK on the TV' : 'the TV-Store screen takes it'));
            log('upload: ' + name + ' (' + size + ' bytes, ' + ids.kind + ' ' + (ids.appId || ids.packageId) + (ids.version ? ' v' + ids.version : '') + ') from ' + from + ' waits for OK on the TV' + (usbWish ? ', asked for on a USB drive' : ''));
            // usb.tpk: this TV-Store hands a .tpk to the TV's installer with appType 0 (0.3.67 and newer), so a head can tell an older one apart.
            fin(200, { ok: true, upload: publicUpload(), usb: { enabled: usbWanted(), drives: usbWanted() ? usbStorages().length : 0, tpk: true }, install: nowWish ? { auto: !why, why: why } : null });
        });
    });
    req.pipe(out);
}

// POST /install { upload, token } from the TV-Store screen: sign the waiting file and install it.
// No catalog, no hash: the person at the TV saw the file, where it came from and pressed Install.
function installUpload(b, cb) {
    if (!UPLOAD || b.upload !== UPLOAD.id) return cb(coded('NO_UPLOAD', 'that file is no longer waiting on the TV; send it again'));
    if (String(b.token || '') !== UPLOAD_TOKEN) { log('upload: refused an install of ' + UPLOAD.name + ' without the token'); return cb(coded('NO_TOKEN', 'only the TV-Store screen may install an uploaded file')); }
    if (UPLOAD_BUSY) return cb(coded('BUSY', 'that file is being installed'));
    if (!DATA_DIR) return cb(new Error('the service has no folder it can write to'));
    var up = UPLOAD, outFile;
    UPLOAD_BUSY = true;
    if (UPLOAD_RESULT && UPLOAD_RESULT.id === up.id) UPLOAD_RESULT.state = 'installing';
    log('install: uploaded ' + up.size + ' bytes, ' + up.name + ' from ' + up.from + ', SHA-256 ' + up.sha256 + ', confirmed on the TV; signing');
    var entry = { appId: up.ids.appId, packageId: up.ids.packageId, kind: up.ids.kind, file: up.name, name: up.ids.name, requiredVersion: up.ids.requiredVersion, tizen: b.tizen, installed: !!b.installed, replace: !!b.replace,
                  certLevel: b.certLevel, manifestPartner: !!up.ids.partner,
                  selfUpdate: b.selfUpdate === true, fromVersion: b.fromVersion, toVersion: up.ids.version };
    // A USB drive asked for (#195): same rule as a catalog install.
    if (b.installPath) {
        if (!usbWanted()) { log('install: a USB drive was asked for but the experiment is off; installing to the TV\'s storage'); }
        else if (!usbPathOk(b.installPath)) { UPLOAD_BUSY = false; return cb(coded('BAD_INSTALL_PATH', 'that USB drive is not one this TV has mounted under ' + MEDIA_DIR)); }
        else entry.installPath = path.resolve(String(b.installPath));
    }
    entry.storage = b.storage;
    var gate = selfGate(entry) || tizenGate(entry);
    if (gate) { UPLOAD_BUSY = false; return cb(gate); }
    outFile = path.join(workDir(entry), 'job-' + Date.now() + '.signed.wgt');
    var noDrive = driveOnlyGate(entry);
    if (noDrive) { UPLOAD_BUSY = false; return cb(noDrive); }
    signAndInstall(entry, up.name.replace(/[^A-Za-z0-9._-]/g, '_'), up.path, outFile, function (err, r) {
        b.workOnUsb = entry.workOnUsb;
        UPLOAD_BUSY = false;
        unlink(outFile);
        // The file is gone once signed (signAndInstall drops it); a failure before that (no
        // certificate yet) keeps the upload waiting for another try.
        if (!err || !fs.existsSync(up.path)) { if (UPLOAD === up) UPLOAD = null; unlink(up.path); }
        // A file sent in by hand comes from no source: the app is read as before #82 again.
        if (!err && entry.packageId) forgetSource(entry.packageId);
        if (UPLOAD_RESULT && UPLOAD_RESULT.id === up.id) {
            UPLOAD_RESULT.state = err ? 'failed' : 'done';
            UPLOAD_RESULT.error = err ? String(err.message || err).slice(0, 400) : null;
            UPLOAD_RESULT.target = !err && r ? r.installTarget || 'internal' : null;
            UPLOAD_RESULT.confirmed = !err && r && r.installTarget === 'usb' ? r.usbConfirmed === true : null;
        }
        cb(err, r);
    });
}

// The page a phone or PC gets at http://<TV IP>:8077/upload: pick a file, send it, then look at
// the TV. Plain, inline, works in any browser of the last ten years.
function uploadPage() {
    var ip = ownIp() || 'this TV', waiting = UPLOAD ? '<p class="ok"><b>' + escHtml(UPLOAD.name) + '</b> is already waiting on the TV. Sending another file replaces it.</p>' : '';
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TV-Store: send an app to the TV</title>'
        + '<style>body{margin:0;background:#0D1B2A;color:#F4F7FB;font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;padding:24px 16px}.card{max-width:520px;margin:0 auto;background:#142638;border-radius:20px;padding:22px}h1{font-size:22px;margin:0 0 6px}p{color:#9FB0C6;line-height:1.5;margin:8px 0}'
        + '.btn{display:block;width:100%;padding:16px;border:0;border-radius:14px;background:#2DD4BF;color:#042F2E;font:inherit;font-weight:700;font-size:18px;margin-top:16px}.btn[disabled]{background:rgba(244,247,251,.14);color:#9FB0C6}input[type=file]{width:100%;margin-top:12px;color:#9FB0C6}'
        + '.bar{height:10px;border-radius:5px;background:rgba(244,247,251,.14);overflow:hidden;margin-top:16px;display:none}.bar i{display:block;height:100%;width:0;background:#2DD4BF}.msg{margin-top:14px;font-size:16px;line-height:1.5}.ok{color:#30C46E}.bad{color:#FF6B5E}.mono{font-family:Menlo,Consolas,monospace;font-size:14px}</style></head>'
        + '<body><div class="card"><h1>Send an app to this TV</h1><p>' + (iplugApk() ? 'Pick a Tizen package (<b>.wgt</b> or <b>.tpk</b>) or an Android app (<b>.apk</b>, installed by ' + escHtml(IPLUG.info.name) + ' on the TV).' : 'Pick a Tizen package (<b>.wgt</b> or <b>.tpk</b>).') + ' It goes to TV-Store on <span class="mono">' + escHtml(ip) + '</span>. Nothing installs until you press <b>Install</b> on the TV screen.</p>' + waiting
        + '<input type="file" id="f" accept="' + (iplugApk() ? '.wgt,.tpk,.apk' : '.wgt,.tpk') + '"><button class="btn" id="b" disabled>Send to the TV</button><div class="bar"><i id="i"></i></div><div class="msg" id="m"></div></div>'
        + '<script>(function(){var f=document.getElementById("f"),b=document.getElementById("b"),m=document.getElementById("m"),bar=document.querySelector(".bar"),i=document.getElementById("i");'
        + 'function esc(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;")}'
        + 'f.onchange=function(){b.disabled=!f.files.length;m.textContent=""};'
        + 'b.onclick=function(){var file=f.files[0];if(!file)return;b.disabled=true;bar.style.display="block";i.style.width="0";m.className="msg";m.textContent="Sending "+file.name+" ("+(file.size/1048576).toFixed(1)+" MB)\\u2026";'
        + 'var x=new XMLHttpRequest();x.open("PUT","/upload?name="+encodeURIComponent(file.name),true);'
        + 'x.upload.onprogress=function(e){if(e.lengthComputable)i.style.width=Math.round(e.loaded/e.total*100)+"%"};'
        + 'x.onload=function(){var r={};try{r=JSON.parse(x.responseText)}catch(e){}if(x.status===200&&r.ok){i.style.width="100%";m.className="msg ok";m.innerHTML="<b>Sent.</b> Now look at the TV: TV-Store shows "+esc(r.upload.name)+" and asks whether to install it."}else{m.className="msg bad";m.textContent="The TV did not take it: "+(r.error||("HTTP "+x.status));b.disabled=false}};'
        + 'x.onerror=function(){m.className="msg bad";m.textContent="Could not reach the TV.";b.disabled=false};x.send(file)}})();</script></body></html>';
}
// The phone page behind Settings, Plugins, "Add a plugin by address": one field for the address.
function pluginPage() {
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TV-Store: add a plugin</title>'
        + '<style>body{margin:0;background:#0D1B2A;color:#F4F7FB;font-family:-apple-system,"Segoe UI",Roboto,Arial,sans-serif;padding:24px 16px}.card{max-width:520px;margin:0 auto;background:#142638;border-radius:20px;padding:22px}h1{font-size:22px;margin:0 0 6px}p{color:#9FB0C6;line-height:1.5;margin:8px 0}'
        + 'label{display:block;margin-top:14px;font-weight:600}input{box-sizing:border-box;width:100%;margin-top:8px;padding:14px;border-radius:12px;border:1px solid rgba(244,247,251,.3);background:#0D1B2A;color:#F4F7FB;font:inherit;font-size:16px}'
        + '.btn{display:block;width:100%;padding:16px;border:0;border-radius:14px;background:#2DD4BF;color:#042F2E;font:inherit;font-weight:700;font-size:18px;margin-top:16px}.btn[disabled]{background:rgba(244,247,251,.14);color:#9FB0C6}.msg{margin-top:14px;font-size:16px;line-height:1.5}.ok{color:#30C46E}.bad{color:#FF6B5E}</style></head>'
        + '<body><div class="card"><h1>Add a plugin to this TV</h1><p>Paste the address of the plugin file its maker gave you. TV-Store then shows on the TV what the plugin is, and nothing is added until you say so there.</p>'
        + '<label for="u">Address of the plugin file</label><input id="u" type="url" inputmode="url" autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="https://example.org/plugin.json">'
        + '<button class="btn" id="b" disabled>Send to the TV</button><div class="msg" id="m"></div></div>'
        + '<script>(function(){var u=document.getElementById("u"),b=document.getElementById("b"),m=document.getElementById("m");'
        + 'u.oninput=function(){b.disabled=!/^https:\\/\\/\\S+$/.test(u.value.trim());m.textContent=""};'
        + 'b.onclick=function(){b.disabled=true;m.className="msg";m.textContent="Sending\\u2026";var x=new XMLHttpRequest();x.open("POST","/plugins/new",true);'
        + 'x.onload=function(){var r={};try{r=JSON.parse(x.responseText)}catch(e){}if(x.status===200&&r.ok){m.className="msg ok";m.textContent="Sent. Now look at the TV: TV-Store shows the plugin and asks whether to add it."}else{m.className="msg bad";m.textContent="The TV did not take it: "+(r.error||("HTTP "+x.status));b.disabled=false}};'
        + 'x.onerror=function(){m.className="msg bad";m.textContent="Could not reach the TV.";b.disabled=false};x.send(JSON.stringify({url:u.value.trim()}))}})();</script></body></html>';
}
function escHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

// ---- an app's user settings (the catalog's user_settings) ---------------------------------------------
// Typed on a phone or PC (the store page), checked here against the signed official catalog's spec and
// kept per package file in the data folder, then written into the package at every install of it, an
// update from the TV included (usersettings.js has the rules, the same as Apps2Samsung's). The values
// can be credentials: written with mode 0600, never logged, never sent out; /ping and the store page
// only learn which keys are set. A repository's app (#82) gets no settings here: its spec is not
// signed by Apps2Samsung, so the page keeps such apps for a phone or PC.
var USET_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-user-settings.json') : null;
var USET = null;
function usetAll() {
    if (USET) return USET;
    try { USET = JSON.parse(fs.readFileSync(USET_FILE, 'utf8')); } catch (e) { USET = {}; }
    if (!USET || typeof USET !== 'object' || Array.isArray(USET)) USET = {};
    return USET;
}
function usetGet(file) { var m = usetAll(); return file && m.hasOwnProperty(file) && m[file] && typeof m[file].values === 'object' ? m[file] : null; }
function usetPut(file, keep) {
    var m = usetAll();
    m[file] = { values: keep, at: new Date().toISOString() };
    if (!USET_FILE) return;
    try { fs.writeFileSync(USET_FILE, JSON.stringify(m), { mode: 384 }); } catch (e) { log('settings: cannot save: ' + e.message); }
}
// Package file -> the keys saved for it (an empty list: saved with every field left empty).
function usetKeys() { var m = usetAll(), out = {}; for (var f in m) if (m.hasOwnProperty(f) && m[f] && m[f].values) out[f] = Object.keys(m[f].values); return out; }
function settingsSpec(cat, u) { return cat && cat.settings && cat.settings[u] ? usersettings.normalize(cat.settings[u]) : null; }
function storeUrl() { var ip = ownIp(); return ip ? 'http://' + ip + ':' + PORT + '/' : 'TV-Store\u2019s page on this TV (Settings shows the address)'; }
// The package at inFile with the app's settings written in (into outFile), or inFile when it has none.
// Refused: required settings that were never filled in on the TV (NEEDS_SETTINGS); an update of an
// app whose settings were filled in on a phone or PC and are not on this TV, which would drop them
// (SETTINGS_ELSEWHERE); a package whose text changed upstream (SETTINGS_PATCH).
function withSettings(entry, cat, u, inFile, outFile, cb) {
    var spec = settingsSpec(cat, u);
    if (!spec) return cb(null, inFile);
    var file = (cat.files && cat.files[u]) || entry.file || '', had = usetGet(file), name = entry.name || file;
    if (!had && entry.installed) {
        log('install: ' + name + ' is on this TV and has settings, none of them saved here; not updating it without them');
        return cb(coded('SETTINGS_ELSEWHERE', name + ' is on this TV with settings typed on the phone or PC that installed it, and they are not on this TV. Updating it from here would drop them. Enter them at ' + storeUrl() + ' (TV-Store then installs it here with them), or update it from Apps2Samsung.'));
    }
    var r = usersettings.resolve(spec, null, had ? had.values : null);
    if (r.errors) {
        var miss = spec.fields.filter(function (f) { return r.errors[f.key]; }).map(function (f) { return f.label; });
        log('install: ' + name + ' needs its settings first (' + Object.keys(r.errors).join(', ') + ')');
        return cb(coded('NEEDS_SETTINGS', name + ' needs its settings before it installs: ' + miss.join('; ') + '. Fill them in at ' + storeUrl() + ' on a phone or PC; TV-Store then installs it here.'));
    }
    var list = usersettings.edits(spec, r.values);
    if (!list.length) { log('install: ' + name + ': no settings filled in, installing it as published'); return cb(null, inFile); }
    usersettings.patch(inFile, outFile, list, function (err, out) {
        if (err && err.code === 'SETTINGS_PATCH') { log('install: ' + name + ': its settings cannot be written: ' + err.message); return cb(coded('SETTINGS_PATCH', name + ' changed upstream, so its settings cannot be written (' + err.message + ') Not installing it; the catalog needs an update.')); }
        if (err) return cb(err);
        log('install: wrote the settings ' + out.keys.join(', ') + ' into ' + out.files.join(', '));
        cb(null, outFile);
    });
}

// ---- the store in a phone or PC browser (#101) --------------------------------------------------------
// http://<TV IP>:8077/ shows the store and has an Install button per app; storepage.js has the page.
// The service installs nothing for it: the TV-Store screen sends what it shows (POST /store/state,
// with the page token, every few seconds while it is open), a browser's Install becomes a request in
// STORE_REQS, the screen picks it up in the answer to its next state and installs it as if OK was
// pressed there, with every check and question it has, and says how it went (POST /store/ack). So
// what a browser can start is exactly what the person at the TV could, and only while TV-Store is
// open there. On by default (Patrick, 2026-11-12); the switch "Install from a browser" in Settings
// turns it off. Who may use it: anyone on the LAN, as /upload, unless the relay's allow list names
// clients, which then holds here too.
var BROWSER_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-browser.json') : null;
var BROWSER_CFG = { enabled: true };
try { if (BROWSER_FILE) { var bcf = JSON.parse(fs.readFileSync(BROWSER_FILE, 'utf8')); if (bcf && typeof bcf.enabled === 'boolean') BROWSER_CFG.enabled = bcf.enabled; } } catch (e) {}
function saveBrowserCfg() {
    if (!BROWSER_FILE) return;
    try { fs.writeFileSync(BROWSER_FILE, JSON.stringify(BROWSER_CFG)); } catch (e) { log('browser: cannot save settings: ' + e.message); }
}
function browserStatus() { var ip = ownIp(); return { enabled: BROWSER_CFG.enabled, url: ip ? 'http://' + ip + ':' + PORT + '/' : null }; }
var STORE = { state: null, at: 0 };     // the screen's last picture of the store, and when it last said it is open
var STORE_LIVE_MS = 15000;             // the screen sends every 3 s; three missed means it is not open
var STORE_REQS = [];                   // { id, key, all, name, from, at, status: waiting|taken|done|failed, message }
function storeLive() { return !!STORE.state && Date.now() - STORE.at < STORE_LIVE_MS; }
// A browser's address is allowed: this TV itself, or any LAN client unless the relay's allow list names some.
function browserAllowed(req) {
    if (fromThisTv(req)) return true;
    var allow = RELAY_CFG.allow || [], ip = relayMod.peerIp(req.socket);
    var ok = !allow.length || allow.indexOf(ip) >= 0;
    noteClient(ip, 'browser', ok);
    return ok;
}
// The name the browser used for the TV: an IP address or a LAN name. A public name pointed at the TV
// (DNS rebinding) would let any web page drive these routes as if it were on the LAN.
function lanHost(req) {
    var h = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
    return !h || /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || /^\[[0-9a-f:.]+\]$/.test(h) || /^[a-z0-9-]+$/.test(h) || /\.(local|lan|home|internal|home\.arpa)$/.test(h);
}
// A POST from another web site (its Origin is not this TV's address) is refused: a page on the
// internet must not be able to start installs from the browser of someone on the LAN.
function sameOrigin(req) {
    var o = req.headers.origin;
    if (!o) return true;
    var m = /^https?:\/\/([^\/]+)$/i.exec(String(o));
    return !!m && m[1].toLowerCase() === String(req.headers.host || '').toLowerCase();
}
function storeJson(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }
function storeApp(key) { var l = (STORE.state && STORE.state.apps) || []; for (var i = 0; i < l.length; i++) if (l[i].key === key) return l[i]; return null; }
function openReqs() { return STORE_REQS.filter(function (r) { return r.status === 'waiting'; }); }
function publicReq(r) { return { id: r.id, key: r.key, all: r.all, name: r.name, from: r.from, at: r.at, status: r.status, message: r.message || '', again: !!r.again }; }
// What GET /store/state gives a browser.
function storePublic() {
    return { ok: true, enabled: BROWSER_CFG.enabled, live: storeLive(), age: STORE.state ? Date.now() - STORE.at : null, state: withSettingsInfo(STORE.state),
             requests: STORE_REQS.slice(-10).map(publicReq) };
}
// The screen's picture with each app's settings form added (official catalog apps only): the fields,
// and which keys are saved on the TV, never their values. The screen sends url and file, not this.
function withSettingsInfo(st) {
    if (!st || !Array.isArray(st.apps) || !CATALOG) return st;
    var out = {}, k;
    for (k in st) if (st.hasOwnProperty(k)) out[k] = st[k];
    out.apps = st.apps.map(function (a) {
        var spec = a && !a.source ? settingsSpec(CATALOG, a.url) : null;
        if (!spec) return a;
        var c = {}, file = (CATALOG.files && CATALOG.files[a.url]) || a.file || '', had = usetGet(file);
        for (k in a) if (a.hasOwnProperty(k)) c[k] = a[k];
        c.settings = usersettings.publicSpec(spec); c.saved = had ? Object.keys(had.values) : []; c.settingsSet = !!had;
        return c;
    });
    return out;
}
// POST /store/install { key } or { all: true } from a browser: checked against what the screen last
// showed, then left for the screen to take. cb(code, answer).
function storeRequest(b, from, cb) {
    if (!BROWSER_CFG.enabled) return cb(403, { ok: false, error: 'Installing from a browser is off in TV-Store\u2019s Settings on the TV.' });
    if (!storeLive()) return cb(409, { ok: false, error: 'TV-Store is not open on the TV. Open it there, then try again.' });
    if (b && b.all === true) return queueRequest(b, from, null, cb);
    var a = storeApp(String((b && b.key) || ''));
    if (!a) return cb(404, { ok: false, error: 'That app is not in the store on the TV.' });
    // An app with settings: what was typed is checked against the signed catalog's spec and kept,
    // before the screen is asked; an app already on the TV may be asked for again with new settings.
    withCatalog(function (err, cat) {
        var spec = !err && !a.source ? settingsSpec(cat, a.url) : null;
        if (!spec) return queueRequest(b, from, a, cb);
        var file = (cat.files && cat.files[a.url]) || a.file || '', had = usetGet(file);
        var given = b.settings && typeof b.settings === 'object' && !Array.isArray(b.settings) ? b.settings : null;
        if (!given && !had) return cb(409, { ok: false, code: 'NEEDS_SETTINGS', error: 'Fill in ' + a.name + '\u2019s settings first.' });
        var r = usersettings.resolve(spec, given, had ? had.values : null);
        if (r.errors) return cb(400, { ok: false, code: 'BAD_SETTINGS', error: 'Check the fields marked in red.', fields: r.errors });
        if (given) { usetPut(file, r.keep); log('settings: ' + a.name + ': saved ' + (Object.keys(r.keep).join(', ') || 'none filled in') + ', from ' + from); }
        queueRequest(b, from, a, cb, !!given);
    });
}
// The request itself, checked against what the screen showed. typed: new settings came with it,
// so an app that is on the TV and current is installed again with them.
function queueRequest(b, from, a, cb, typed) {
    var all = !a, name;
    if (all) {
        var n = (STORE.state.apps || []).filter(function (x) { return x.update && x.can && (!x.settings || x.settingsSet); }).length;
        if (!n) return cb(409, { ok: false, error: 'There are no updates to install.' });
        name = n === 1 ? '1 update' : n + ' updates';
    } else {
        var again = typed && a.installed !== null && !a.why;
        if (!a.can && !again) return cb(409, { ok: false, error: a.why || (a.installed !== null ? 'It is on the TV already.' : 'It cannot be installed from here.') });
        name = a.name;
    }
    var key = all ? '*all' : a.key;
    var dup = STORE_REQS.filter(function (r) { return r.key === key && (r.status === 'waiting' || r.status === 'taken'); })[0];
    if (dup) return cb(200, { ok: true, request: publicReq(dup) });
    if (openReqs().length >= 20) return cb(429, { ok: false, error: 'The TV has 20 requests waiting already.' });
    var r = { id: crypto.randomBytes(8).toString('hex'), key: key, all: all, name: name, from: from, at: new Date().toISOString(), status: 'waiting', message: '', again: !!(typed && !all) };
    STORE_REQS.push(r);
    if (STORE_REQS.length > 50) STORE_REQS.splice(0, STORE_REQS.length - 50);
    log('browser: ' + from + ' asks for ' + (all ? 'Update all (' + name + ')' : name) + '; the TV-Store screen takes it');
    cb(200, { ok: true, request: publicReq(r) });
}
// POST /store/state { token, state? } from the screen: a new picture, or none when nothing changed
// (it still says the screen is open). The answer carries the requests waiting for it, and want: true
// when the service has no picture (it restarted), so the screen sends the whole one again.
function storeState(b) {
    if (b.state && typeof b.state === 'object' && !Array.isArray(b.state)) STORE.state = b.state;
    if (STORE.state) STORE.at = Date.now();
    return { ok: true, want: !STORE.state, enabled: BROWSER_CFG.enabled, requests: BROWSER_CFG.enabled ? openReqs().map(publicReq) : [], userSettings: usetKeys() };
}
// POST /store/ack { token, id, status, message } from the screen: it took a request, or it ended.
function storeAck(b) {
    var r = STORE_REQS.filter(function (x) { return x.id === b.id; })[0];
    if (!r || !/^(taken|done|failed)$/.test(String(b.status))) return false;
    r.status = b.status; r.message = String(b.message || '').slice(0, 400);
    log('browser: ' + r.name + ' (asked for from ' + r.from + ') ' + (r.status === 'taken' ? 'taken by the TV-Store screen' : r.status === 'done' ? 'installed' : 'not installed: ' + (r.message || 'no reason given')));
    return true;
}
// Apply { enabled } from Settings.
function applyBrowserSettings(o) {
    BROWSER_CFG.enabled = o.enabled;
    saveBrowserCfg();
    if (!o.enabled) STORE_REQS.forEach(function (r) { if (r.status === 'waiting') { r.status = 'failed'; r.message = 'Installing from a browser was turned off on the TV.'; } });
    log('browser: installing from a browser is ' + (o.enabled ? 'on' : 'off') + ' (the switch in Settings)');
}

function logText() {
    var t = '';
    try { t += '--- previous run ---\n' + fs.readFileSync(LOG_PREV, 'utf8') + '\n'; } catch (e) {}
    try { t += '--- this run ---\n' + fs.readFileSync(LOG_FILE, 'utf8'); } catch (e) { t += '--- this run (memory) ---\n' + LOGS.join('\n') + '\n'; }
    return t;
}

// Every address of this TV, loopback included: the only peers the service answers (besides /log.txt).
function ownAddresses() {
    var out = ['127.0.0.1'];
    try { var ifs = os.networkInterfaces();
        for (var n in ifs) for (var i = 0; i < ifs[n].length; i++) if (ifs[n][i].family === 'IPv4') out.push(ifs[n][i].address);
    } catch (e) {}
    return out;
}
// A2S_NOT_OWN names addresses to treat as another device (the tests: 127.0.0.2 stands in for a PC).
var NOT_OWN = String(process.env.A2S_NOT_OWN || '').split(',').map(function (a) { return a.trim(); }).filter(Boolean);
function fromThisTv(req) {
    var a = relayMod.peerIp(req.socket);
    if (NOT_OWN.indexOf(a) >= 0) return false;
    return /^127\./.test(a) || ownAddresses().indexOf(a) >= 0;
}

// This TV's own LAN IPv4: the address sdbd accepts a connection on (phase 0: not loopback), and the
// one a phone or PC is given in the QR codes. A TV can have several (cable, Wi-Fi, Wi-Fi Direct, a
// self-assigned one), so ownaddr.js picks: the one a phone last reached this service on, then the
// active connection the screen read from Tizen, then a guess. A change of the choice goes in the log.
var ADDR_REACHED = null, ADDR_SCREEN = null, ADDR_SAID = null;
function ownAddress() {
    var ifs = null;
    try { ifs = os.networkInterfaces(); } catch (e) {}
    var a = ownaddr.pick(ifs, { reached: ADDR_REACHED, screen: ADDR_SCREEN });
    var said = a.ip + '|' + a.why + '|' + a.others.join(',');
    if (said !== ADDR_SAID) {
        ADDR_SAID = said;
        var why = { reached: 'a phone or PC reached TV-Store on it', screen: 'the TV\'s active connection, as the screen read it', guess: 'a guess, nothing has connected yet', only: 'the only one', none: '' }[a.why];
        log('address: ' + (a.ip ? 'phones and PCs are given ' + a.ip + ' (' + why + ')' + (a.others.length ? '; this TV also has ' + a.others.join(', ') : '') : 'this TV has no network address, so no phone or PC can reach TV-Store'));
    }
    return a;
}
function ownIp() { return ownAddress().ip; }
// A request from the network came in on one of this TV's addresses: that address works.
function noteReached(req) {
    try {
        var local = ownaddr.clean(req.socket.localAddress), peer = relayMod.peerIp(req.socket);
        if (!local || /^127\./.test(local) || local === ADDR_REACHED) return;
        if (/^127\./.test(peer) || ownAddresses().indexOf(peer) >= 0) return;      // the TV talking to itself proves nothing
        ADDR_REACHED = local;
    } catch (e) {}
}

// HTTPS without certificate validation: the TV's CA store is too old for today's chains, so
// nothing fetched here is trusted for where it came from. The catalog is trusted through its
// signature and a package through the hash the catalog gives it (catalog.js).
var CONNECT_TIMEOUT_MS = 6000;
var FAILOVER_RETRIES = 3;
function requestOpts(u, state) {
    var o = url.parse(u), secure = o.protocol === 'https:', r = RESOLVE[String(o.hostname || '').toLowerCase()];
    var opts = { protocol: o.protocol, hostname: r ? r.host : o.hostname, port: r ? r.port : (o.port || (secure ? 443 : 80)), path: o.path,
                 headers: { 'User-Agent': 'Apps2Samsung-TV-Store' } };
    if (r) { opts.headers.Host = o.host; opts.servername = o.hostname; }
    if (secure) opts.rejectUnauthorized = false;
    if (state && !r) opts.lookup = ipfailover.makeLookup(state);
    return { opts: opts, mod: secure ? https : http };
}
// lim (optional): { maxBytes, deadlineMs }, for what someone other than Apps2Samsung publishes (#82):
// a response bigger than maxBytes is cut off with err.reason 'size', and the whole fetch, redirects
// included, gives up after deadlineMs. Five redirects at most, 30 s of silence at most, always.
function get(u, cb, hops, lim, attempt) {
    hops = hops || 0; lim = lim || {}; attempt = attempt || 0;
    if (lim.deadlineMs && !lim.until) lim = { maxBytes: lim.maxBytes, until: Date.now() + lim.deadlineMs };
    if (hops > 5) return cb(new Error('too many redirects for ' + u));
    var done = false, gotRes = false, timer = null, req, state = { lastIp: null, poolSize: 0 };
    function fin(err, buf) { if (done) return; done = true; if (timer) clearTimeout(timer); cb(err, buf); }
    function tooBig() { var e = new Error('the answer from ' + u + ' is larger than ' + lim.maxBytes + ' bytes'); e.reason = 'size'; return e; }
    var ro = requestOpts(u, state);
    req = ro.mod.get(ro.opts, function (res) {
        gotRes = true;
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume(); logv('http: ' + res.statusCode + ' redirect to ' + res.headers.location);
            if (done) return;
            done = true; if (timer) clearTimeout(timer);
            return get(url.resolve(u, res.headers.location), cb, hops + 1, lim, 0);
        }
        if (res.statusCode !== 200) { res.resume(); return fin(new Error('HTTP ' + res.statusCode + ' for ' + u)); }
        if (lim.maxBytes && parseInt(res.headers['content-length'] || '0', 10) > lim.maxBytes) { req.abort(); return fin(tooBig()); }
        var chunks = [], size = 0;
        res.on('data', function (d) {
            size += d.length;
            if (lim.maxBytes && size > lim.maxBytes) { req.abort(); return fin(tooBig()); }
            chunks.push(d);
        });
        res.on('end', function () { fin(null, Buffer.concat(chunks)); });
        res.on('error', fin);
    });
    if (ro.opts.lookup) ipfailover.attachConnectTimeout(req, state, CONNECT_TIMEOUT_MS);
    req.on('error', function (err) {
        if (!done && !gotRes && ro.opts.lookup && state.lastIp && state.poolSize > 1 && attempt < FAILOVER_RETRIES && (!lim.until || Date.now() < lim.until)) {
            done = true; if (timer) clearTimeout(timer);
            ipfailover.markBad(state.lastIp);
            log('http: ' + state.lastIp + ' failed (' + err.message + '); retrying on another IP');
            return get(u, cb, hops, lim, attempt + 1);
        }
        fin(err);
    });
    req.setTimeout(30000, function () { req.abort(); });
    if (lim.until) timer = setTimeout(function () { req.abort(); fin(new Error('no complete answer from ' + u + ' in time')); }, Math.max(1, lim.until - Date.now()));
}

// get() to a file, hashing on the way: cb(err, { size, sha256 }). A package never sits in memory.
function getToFile(u, file, cb, hops, attempt) {
    hops = hops || 0; attempt = attempt || 0;
    if (hops > 5) return cb(new Error('too many redirects for ' + u));
    var done = false, gotRes = false, state = { lastIp: null, poolSize: 0 };
    function fin(err, r) { if (done) return; done = true; cb(err, r); }
    var ro = requestOpts(u, state);
    var req = ro.mod.get(ro.opts, function (res) {
        gotRes = true;
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); done = true; logv('http: ' + res.statusCode + ' redirect to ' + res.headers.location); return getToFile(url.resolve(u, res.headers.location), file, cb, hops + 1, 0); }
        if (res.statusCode !== 200) { res.resume(); return fin(new Error('HTTP ' + res.statusCode + ' for ' + u)); }
        var h = crypto.createHash('sha256'), size = 0, out = fs.createWriteStream(file);
        res.on('data', function (d) { size += d.length; h.update(d); });
        res.on('error', fin); out.on('error', fin);
        out.on('finish', function () { fin(null, { size: size, sha256: h.digest('hex') }); });
        res.pipe(out);
    });
    if (ro.opts.lookup) ipfailover.attachConnectTimeout(req, state, CONNECT_TIMEOUT_MS);
    req.on('error', function (err) {
        if (!done && !gotRes && ro.opts.lookup && state.lastIp && state.poolSize > 1 && attempt < FAILOVER_RETRIES) {
            done = true;
            ipfailover.markBad(state.lastIp);
            log('http: ' + state.lastIp + ' failed (' + err.message + '); retrying on another IP');
            return getToFile(u, file, cb, hops, attempt + 1);
        }
        fin(err);
    });
    req.setTimeout(30000, function () { req.abort(); });
}

// POST body JSON helper
function body(req, cb) { var c = []; req.on('data', function (d) { c.push(d); }); req.on('end', function () { try { cb(null, c.length ? JSON.parse(Buffer.concat(c).toString('utf8')) : {}); } catch (e) { cb(e); } }); }

function cors(res, code, type) { res.writeHead(code, { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' }); }
function json(res, code, obj) { cors(res, code, 'application/json'); res.end(JSON.stringify(obj)); }

// The full install pipeline for one package. progress via log; final state via cb.
function install(entry, cb) {
    var downloadUrl = entry.url, remoteName = (entry.file || 'package.wgt').replace(/[^A-Za-z0-9._-]/g, '_');
    // A USB drive asked for (#195): only when the experiment is on and the path is one of this TV's own
    // mounts. Otherwise it is dropped and the app installs on the TV's own storage as usual.
    if (entry.installPath) {
        if (!usbWanted()) { log('install: a USB drive was asked for but the experiment is off; installing to the TV\'s storage'); entry.installPath = null; }
        else if (!usbPathOk(entry.installPath)) return cb(coded('BAD_INSTALL_PATH', 'that USB drive is not one this TV has mounted under ' + MEDIA_DIR));
        else entry.installPath = path.resolve(String(entry.installPath));
    }
    // Only what the signed catalog, or a signed repository the user added (#82), lists, with the
    // hash it gives: the loopback port is open to every app on the TV, and none of them gets to
    // choose what is signed with the user's certificate. (A file the user sent in by hand goes
    // through installUpload instead, behind the token only the TV-Store screen has.)
    trustFor(entry.source, function (err, cat) {
        if (err) return cb(err);
        if (!cat.index.hasOwnProperty(downloadUrl)) return cb(coded('NOT_IN_CATALOG', 'this download is not in ' + cat.label));
        var want = cat.index[downloadUrl];
        if (!want) return cb(coded('NO_HASH', 'the catalog has no hash for this file, so the TV cannot check it; install it from Apps2Samsung on a phone or PC'));
        // An installed app updates from the source it came from (#82). Another source's copy of the
        // same package replaces it only when the person at the TV said so. Checked once the package
        // says where it goes on this TV: another app's id is no replace when the package gets its own (#84).
        function sourceSwitch() {
            var from = installedFrom(entry);
            if (from && from !== cat.id && entry.switchSource !== true) {
                log('install: ' + entry.packageId + ' came from ' + sourceLabel(from) + ', not from ' + cat.label + '; not switching without a yes on the TV');
                return coded('SOURCE_SWITCH', (entry.name || entry.packageId) + ' on this TV came from ' + sourceLabel(from) + '. Installing this copy from ' + cat.label + ' replaces it, and its updates then come from there. Confirm that on the TV first.');
            }
            if (from && from !== cat.id) log('install: moving ' + entry.packageId + ' from ' + sourceLabel(from) + ' to ' + cat.label + ', confirmed on the TV');
            return null;
        }
        var early = entry.tvApps ? null : sourceSwitch();
        if (early) return cb(early);
        var done = cb;
        cb = function (err, r) {
            if (!err) {
                toldAfterInstall(entry);
                rememberSource(entry.packageId, cat.id);
                if (entry.renamed) rememberRename(entry, cat.id);
                if (r) { r.source = cat.id; r.packageId = entry.packageId; r.appId = entry.appId || ''; if (entry.renamed) r.renamed = { from: entry.renamed.from, to: entry.renamed.to, why: entry.renamed.why, other: entry.renamed.other || null }; }
            }
            done(err, r);
        };
        entry.catalogLevel = cat.levels[downloadUrl] || '';
        entry.key = (cat.keys && cat.keys[downloadUrl]) || '';
        if (!DATA_DIR) return cb(new Error('the service has no folder it can write to'));
        var own = selfGate(entry);
        if (own) return cb(own);
        var workIn = workDir(entry), noDrive = driveOnlyGate(entry);
        if (noDrive) return cb(noDrive);
        var base = path.join(workIn, 'job-' + Date.now()), inFile = base + '.in.wgt', outFile = base + '.signed.wgt', renFile = base + '.renamed.wgt', setFile = base + '.settings.wgt';
        function clean(err, r) { [inFile, outFile, renFile, setFile].forEach(function (f) { try { fs.unlinkSync(f); } catch (e) {} }); cb(err, r); }
        log('install: downloading ' + downloadUrl);
        var started = Date.now();
        getToFile(downloadUrl, inFile, function (err, got) {
            logv('timing: download took ' + (Date.now() - started) + ' ms');
            if (err) return clean(err);
            if (got.sha256 !== want) { log('install: hash mismatch, got ' + got.sha256 + ' want ' + want); return clean(coded('HASH_MISMATCH', 'the download does not match ' + cat.label + ' (SHA-256 differs); not installing it')); }
            log('install: downloaded ' + got.size + ' bytes, SHA-256 matches ' + cat.label + '; signing');
            // The Tizen version the package asks for, against the one the page reports for this TV
            // (#47): a package the TV would refuse with [118, -19] is turned away before the push.
            manifest.read(inFile, function (err, ids) {
                if (err) logv('install: could not read the manifest (' + err.message + '); the TV decides');
                else { entry.kind = ids.kind; entry.requiredVersion = ids.requiredVersion; entry.manifestPartner = !!ids.partner; }
                var gate = tizenGate(entry);
                if (gate) return clean(gate);
                var mids = err ? null : ids;
                // The app's settings (user_settings) first, then a package id of its own (#84) on top.
                withSettings(entry, cat, downloadUrl, inFile, setFile, function (err, setIn) {
                    if (err) return clean(err);
                    placeOnTv(entry, mids, setIn, renFile, function (err, file) {
                        if (err) return clean(err);
                        var sw = entry.tvApps ? sourceSwitch() : null;
                        if (sw) return clean(sw);
                        signAndInstall(entry, remoteName, file, outFile, clean);
                    });
                });
            });
        });
    });
}

function coded(code, message) { var e = new Error(message); e.code = code; return e; }

// ---- another app's package id (#84) -----------------------------------------------------------------
// What the page says the TV has, { packageId: [names] } (tizen.application.getAppsInfo), cleaned up;
// null when it did not say (an older page), which leaves every package on its own id as before.
function tvAppsOf(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    var out = {};
    for (var k in v) {
        if (!v.hasOwnProperty(k) || !pkgid.isValidId(k)) continue;
        var names = Array.isArray(v[k]) ? v[k] : [v[k]];
        out[k] = names.filter(function (n) { return typeof n === 'string'; }).map(function (n) { return n.slice(0, 200); }).slice(0, 20);
    }
    return out;
}
// The renames made on this TV, oldest first: [{ originalPackageId, newPackageId, originalAppId,
// newAppId, key, source, file, at }]. Kept so another build of a renamed app lands on its tile, and
// so the page can tell which catalog entry a renamed app came from. The id itself is derived from
// the catalog entry, so a rename Apps2Samsung made is found without a record.
var RENAMES = null, RENAMES_NAME = '.a2s-package-renames.json';
function renames() {
    if (RENAMES) return RENAMES;
    try { RENAMES = JSON.parse(fs.readFileSync(path.join(DATA_DIR, RENAMES_NAME), 'utf8')); } catch (e) { RENAMES = []; }
    if (!Array.isArray(RENAMES)) RENAMES = [];
    return RENAMES;
}
function rememberRename(entry, source) {
    var r = entry.renamed, list = renames().filter(function (x) { return x.newPackageId !== r.to; });
    list.push({ originalPackageId: r.from, newPackageId: r.to, originalAppId: r.fromAppId || '', newAppId: entry.appId || '', key: entry.key || '', source: source || 'official', file: entry.file || '', at: new Date().toISOString() });
    RENAMES = list;
    if (DATA_DIR) { try { fs.writeFileSync(path.join(DATA_DIR, RENAMES_NAME), JSON.stringify(list)); } catch (e) { log('install: cannot save the package id rename: ' + e.message); } }
}
// Decides where the package at inFile goes on this TV (pkgid.decide) and renames it into renFile
// when it gets an id of its own; cb(err, the file to sign). entry.packageId and entry.appId are the
// ones it installs under afterwards, entry.renamed says what changed.
function placeOnTv(entry, ids, inFile, renFile, cb) {
    entry.tvApps = tvAppsOf(entry.tvApps);
    // The id the screen asked for, when a head said which catalog file is under it (toldApps).
    var asked = typeof entry.packageId === 'string' ? entry.packageId : '', word = asked && toldApps().hasOwnProperty(asked) ? { packageId: asked, key: toldApps()[asked].key } : null;
    // The package's own ids over what the page took from the catalog.
    if (ids) { entry.packageId = ids.packageId || entry.packageId; entry.appId = ids.appId || entry.appId; }
    if (!ids || !entry.tvApps) return cb(null, inFile);
    var d = pkgid.decide({ kind: ids.kind, packageId: ids.packageId, names: ids.names, key: entry.key, tvApps: entry.tvApps, renames: renames(), told: word });
    var name = ids.name || entry.name || ids.packageId;
    function onTv(id) { return entry.tvApps.hasOwnProperty(id); }
    if (d.taken) {
        if (entry.replaceOther === true) {
            log('install: ' + ids.packageId + ' is ‘' + d.taken + '’ on this TV, and ' + name + ' replaces it, confirmed on the TV');
            entry.installed = true;
            return cb(null, inFile);
        }
        log('install: ' + name + ' uses package id ' + ids.packageId + ', which ‘' + d.taken + '’ on this TV has; ' + (ids.kind === 'tpk' ? 'a native app keeps its own id' : 'the catalog names no entry to derive another id from') + ', so not installing without a yes on the TV');
        return cb(coded('PACKAGE_ID_TAKEN', 'Already on your TV: ' + d.taken + '. Installing ' + name + ' would replace it' + (ids.kind === 'tpk' ? ' (a native app cannot be installed under another id)' : '') + '.'));
    }
    if (!d.rename) {
        if (ids.packageId) entry.installed = onTv(ids.packageId);
        return cb(null, inFile);
    }
    log('install: ' + (d.why === 'collision'
        ? name + ' uses package id ' + ids.packageId + ', which ‘' + d.other + '’ on this TV already has; installing it as a separate app under ' + d.rename
        : name + ' is on this TV as ' + d.rename + ' (renamed from ' + ids.packageId + ' when it was installed); updating that copy'));
    pkgid.rewrite(inFile, renFile, ids.packageId, d.rename, function (err, r) {
        if (err) { log('install: the rename failed: ' + err.message); return cb(coded('RENAME_FAILED', 'TV-Store could not give ' + name + ' a package id of its own: ' + err.message)); }
        logv('install: renamed ' + r.from + ' to ' + r.to + ' in ' + r.files.join(', '));
        manifest.read(renFile, function (err, now) {
            if (err) return cb(coded('RENAME_FAILED', 'the renamed package does not read back: ' + err.message));
            entry.renamed = { from: ids.packageId, to: d.rename, why: d.why, other: d.other || null, fromAppId: ids.appId };
            entry.packageId = now.packageId; entry.appId = now.appId; entry.installed = onTv(now.packageId);
            cb(null, renFile);
        });
    });
}
// GET /pkgids: download URL -> the package id a rename gives that file, for every file of the
// official catalog and of each repository that verified, so the page finds a renamed app (#84).
// Second: the official catalog's removed apps by package id (#87), renamed ids included, which
// the page cannot derive itself.
function pkgIds(cb) {
    withCatalog(function (err, cat) {
        var out = {}, u;
        if (cat && cat.keys) for (u in cat.keys) if (cat.keys.hasOwnProperty(u)) out[u] = pkgid.derive(cat.keys[u]);
        withSources(false, function (list) {
            list.forEach(function (r) {
                if (!r.verified || !r.verified.files) return;
                for (var u in r.verified.files) if (r.verified.files.hasOwnProperty(u)) out[u] = pkgid.derive(pkgid.key(r.source.url, r.verified.files[u]));
            });
            cb(out, (cat && cat.removed) || {});
        });
    });
}

// The page sends the TV's platform version with every install (entry.tizen, "4.0"); the package's
// own manifest says what it asks for (entry.requiredVersion). A mismatch is refused here with the
// reason, instead of by the TV with a bare [118, -19] (#44, #47). Either side unknown: no gate.
function tizenGate(entry) {
    var tv = refusals.tizenVersionOf(entry), req = entry.requiredVersion || '';
    if (!manifest.needsNewer(req, tv)) return null;
    log('install: ' + (entry.file || 'the package') + ' asks for Tizen ' + req + ', this TV runs Tizen ' + tv + '; not pushing it');
    return coded('NEEDS_NEWER_TIZEN', 'This app asks for Tizen ' + req + ' or newer, and this TV runs Tizen ' + tv + '. The TV would refuse it. If the catalog has a build for older sets, pick that one.');
}

// An app installed from a phone or PC carries that device's author certificate, and the TV only
// updates it with the same one (#44). When the page asks for a replace, the old copy goes first
// (0 vd_appuninstall, the verb the heads use), on its own connection; a refusal is logged and the
// install goes ahead anyway, so the TV's own answer is what the user sees.
// With wascmd doing the installs (#57) sdbd may be out of reach (Host PC IP at a phone or PC), and
// the removal is the one step that still needs it: going ahead would hit the same mismatch and
// offer the same removal again, so that case stops here with what to do instead. (wascmd's own
// uninstall flag is not documented; the usage text logged before the first install is where it
// will be read from.)
function removeOld(entry, cb) {
    if (!entry.replace || !entry.packageId) return cb();
    if (iplugCan('uninstall')) {
        log('install: removing the old copy of ' + entry.packageId + ' first, through ' + IPLUG.info.name + ' (installed with another certificate)');
        return iplugDo('uninstall', { packageId: entry.packageId, appId: entry.appId, name: entry.name || entry.file }, function (err, r) {
            if (err && err.transport) { log('install: ' + err.message + '; removing it the usual way'); return removeOldUsual(entry, cb); }
            if (err) { log('install: ' + IPLUG.info.name + ' did not remove the old copy'); return cb(err); }
            log('install: ' + IPLUG.info.name + ' removed the old copy of ' + entry.packageId + (r.already ? ' (it was gone already)' : ''));
            cb();
        });
    }
    removeOldUsual(entry, cb);
}
function removeOldUsual(entry, cb) {
    log('install: removing the old copy of ' + entry.packageId + ' first (installed with another certificate)');
    connectSdb(sdbHosts(), function (err, c) {
        if (err) {
            log('install: could not remove the old copy: ' + err.message);
            if (wascmdWanted()) return cb(coded('REPLACE_NEEDS_SDB', 'TV-Store cannot remove the old copy: that step still goes through the TV’s developer connection, and ' + err.message + ' Or remove the app from the TV’s Apps menu by hand, then install it from here.'));
            return cb();
        }
        c.shell('0 vd_appuninstall ' + entry.packageId, function (err, out) {
            c.end();
            log('install: vd_appuninstall reply: ' + (err ? err.message : out.replace(/\s+/g, ' ').slice(0, 200)));
            cb();
        });
    });
}

// sdbd on this TV, at the first address that completes the handshake (#26, #52). Developer Mode's
// Host PC IP lets a connection in only on the address it names, which is either the TV's own LAN IP
// or 127.0.0.1 (a rooted TV is pinned there), so both are tried and whichever answers is kept and
// tried first next time (SDB_WORKED). After them, another app's sdb tunnel on 127.0.0.1 (#90): Vetro
// holds sdbd's one connection for as long as it runs and shares it there, so with Vetro on the TV
// both direct addresses are dropped and the tunnel is the way in. The TV keeps one app out of another
// app's port on loopback (EHOSTUNREACH on an S95F), so the tunnel is tried on the TV's own LAN IP as
// well, which Vetro lets in with its "Allow SDB from the local network" switch on. Not when TV-Store's
// own relay has that port: the relay only leads back to the same sdbd. When none gets in, the error
// says what to change on the TV instead of the socket error.
var SDB_WORKED = null;
// This TV's DUID as sdbd gives it (`0 getduid`): the id Samsung puts in a distributor certificate's
// device list. The one a web app reads (webapis.productinfo) is another id on many sets, and held
// against a certificate it said "does not cover this TV" on a set the certificate installs on. Read
// once over a developer connection that is open anyway, and kept.
var DUID_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-duid') : null;
var DUID = '';
try { if (DUID_FILE) { var savedDuid = fs.readFileSync(DUID_FILE, 'utf8').trim(); if (/^[A-Za-z0-9]{6,40}$/.test(savedDuid)) DUID = savedDuid; } } catch (e) {}
var SDB_ACTIVE = 0;            // TV-Store's own developer connections open now (the relay says so to a client sdbd drops)
function learnDuid(c, done) {
    if (DUID) return done();
    c.shell('0 getduid', function (err, out) {
        // Cut short after DUID_WAIT: a set that does not answer this must not hold up what the connection is for.
        var m = err ? null : /(?:^|\n)\s*([A-Za-z0-9]{6,40})\s*(?:\r?\n|$)/.exec(String(out || ''));
        if (m) { DUID = m[1]; log('duid: this TV is ' + DUID + ' (from sdbd)'); try { if (DUID_FILE) fs.writeFileSync(DUID_FILE, DUID); } catch (e) {} }
        else logv('duid: sdbd did not give one (' + (err ? err.message : String(out || '').replace(/\s+/g, ' ').slice(0, 80)) + ')');
        done();
    }, DUID_WAIT);
}
function tunnelPort() { var s = relay.status(); return s.listening && s.port === TUNNEL_PORT ? 0 : TUNNEL_PORT; }
function sdbHosts() { return sdbhosts.targets(ownIp(), SDB_WORKED, SDB_PORT, tunnelPort()); }
function sdbName(t) { return t.tunnel ? t.host + ':' + t.port + ' (another app\u2019s sdb tunnel, as Vetro has' + (t.host === sdbhosts.LOOPBACK ? '' : ', through this TV\u2019s own IP') + ')' : t.host; }
function connectSdb(hosts, cb, i, seen) {
    i = i || 0; seen = seen || [];
    var t = hosts[i];
    var c = new sdb.SdbClient(t.host, t.port);
    c.trace = VERBOSE ? function (m) { logv('sdb ' + t.host + ':' + t.port + ': ' + m); } : null;
    c.connect(function (err) {
        if (!err) {
            SDB_WORKED = t; log('install: sdb connected to ' + sdbName(t) + ', first frame ' + c.firstFrame);
            if (!t.tunnel && t.host === sdbhosts.LOOPBACK) relayLoopbackSeen();
            SDB_ACTIVE++;
            var endSdb = c.end, ended = false;
            c.end = function () { if (!ended) { ended = true; SDB_ACTIVE--; } return endSdb.apply(c, arguments); };
            return learnDuid(c, function () { cb(null, c); });
        }
        c.end();
        log('install: ' + err.message);
        seen.push({ host: t.host, code: err.code, frame: c.firstFrame, tunnel: t.tunnel });
        if (i + 1 < hosts.length) return connectSdb(hosts, cb, i + 1, seen);
        SDB_WORKED = null;   // the remembered address stopped answering; relearn next time
        cb(sdbAdvice(err, seen));
    });
}

// What the user can do about a failed sdb connection. A refused connection means sdbd is not
// listening: Developer Mode is off. One that sdbd accepts and drops without a word is what a caller
// the Host PC IP does not name gets (#26). Both the TV's own IP and 127.0.0.1 are tried (#52), so a
// drop on every address means Host PC IP points somewhere else (a phone or PC). Unless a phone or PC
// is on the developer connection right now: sdbd takes one client at a time (seen on a 2019 Tizen
// 5.0 set, #73), and drops a second one the same silent way. The relay knows about its own sessions,
// so with one open the drop is read as that, not as a wrong Host PC IP. Only the direct attempts
// count here: a tunnel that is not there, or that cannot reach sdbd either, says nothing new. Except
// when the TV kept TV-Store out of the tunnel's port on loopback (#90): then another app (Vetro)
// listens there and holds sdbd, and the drops say that, not a wrong Host PC IP.
function sdbAdvice(err, seen) {
    var held = sdbhosts.heldByApp(seen);
    seen = seen.filter(function (s) { return !s.tunnel; });
    var ip = ownIp();
    var either = 'this TV\u2019s own IP' + (ip ? ' (' + ip + ')' : '') + ' or 127.0.0.1';
    if (seen.every(function (s) { return s.code === 'ECONNREFUSED'; }))
        return coded('DEV_MODE_OFF', 'Developer Mode is off on this TV. Turn it on (Apps, then 1 2 3 4 5) with Host PC IP set to ' + either + ', restart the TV and try again.');
    var dropped = seen.some(function (s) { return !s.frame && /^(ECONNRESET|EPIPE|SDB_CLOSED)$/.test(s.code || ''); });
    var busy = relayStatus().sessions;
    if (dropped && busy > 0)
        return coded('SDB_BUSY', 'The TV\u2019s developer connection is in use: a phone or PC is connected to this TV through the relay (' + busy + (busy === 1 ? ' session' : ' sessions') + '), and the TV takes one connection at a time. Close Apps2Samsung there, or wait until it is done, and try again.');
    if (dropped && held && held.lanBlocked)
        return coded('APP_HOLDS_SDB', 'Another app on this TV, most likely Vetro, holds the TV\u2019s developer connection, and the TV does not let TV-Store into that app\u2019s sdb tunnel. Until that app lets other apps on the TV in, install from a phone or PC: turn on Vetro\u2019s \u201cAllow SDB from the local network\u201d and connect Apps2Samsung to ' + (ip || 'this TV') + ':' + TUNNEL_PORT + '.');
    if (dropped && held)
        return coded('APP_HOLDS_SDB', 'Another app on this TV, most likely Vetro, holds the TV\u2019s developer connection, and TV-Store can only reach it through that app\u2019s sdb tunnel on this TV\u2019s own IP. In Vetro, turn on \u201cAllow SDB from the local network\u201d and try again. Host PC IP stays at 127.0.0.1.');
    if (dropped)
        return coded('HOST_PC_IP', 'The TV turned the install away. In Developer Mode (Apps, then 1 2 3 4 5), Host PC IP must be ' + either + ', not a phone or PC. Change it, restart the TV and try again.');
    return err;
}

// Which privilege level an install signs with (#50), from entry: certLevel is the choice made on
// the TV ('public' | 'partner', Sign with in the app sheet); catalogLevel 'partner' is the
// catalog's word that the app cannot do without one; manifestPartner is a partner-level privilege
// in the package's own manifest. The first two are firm: { want } names the level and the install
// is refused when the TV holds no such profile. The manifest alone only makes Partner the first
// choice for a package the TV has not installed before, when it holds one: { prefer }.
function wantedLevel(entry, store, remembered) {
    var wish = /^(public|partner)$/.test(String(entry.certLevel || '')) ? entry.certLevel : '';
    var want = wish || (entry.catalogLevel === 'partner' ? 'partner' : '');
    var why = wish ? 'chosen on the TV' : want ? 'the catalog says this app needs one' : '';
    if (want) return { want: want, why: why, missing: !certs.has(store, want) };
    if (entry.manifestPartner && !remembered && certs.has(store, 'partner')) return { prefer: 'partner', why: 'the package asks for partner-level privileges' };
    return {};
}
function missingLevel(want, store) {
    var have = certs.summary(store).map(function (c) { return '\u2018' + c.name + '\u2019' + (c.level === 'unknown' ? '' : ' (' + levelName(c.level) + ')'); }).join(', ');
    if (want === 'partner') return coded('NEEDS_PARTNER', 'This app needs a Partner certificate, and this TV only holds ' + (have || 'none') + '. In Apps2Samsung on your phone or PC, set the signing certificate to Partner in Settings and install any app once, so it creates one; then press Arm TV-Store again. Both certificates come along.');
    return coded('NEEDS_PUBLIC', 'Public was chosen for this app, and this TV only holds ' + (have || 'none') + '. Arm this TV again from a phone or PC that has a Public certificate, or pick Partner.');
}

// Signs with the profile the package took last time (else the head's first choice), pushes and
// installs. A TV only updates an app with the author certificate it was installed with (#44): when
// it refuses the certificate ("same id and different certificate", or any other [118, -12]: a
// distributor that does not cover this set, a chain the TV will not take), the next profile on
// this TV is tried, from the same input file, until one is taken or none is left. The answer is
// then the mismatch when any attempt was one, else the last refusal. inFile is gone once an
// attempt was signed; a failure before that (no certificate yet) keeps it, so an upload stays waiting.
function signAndInstall(entry, remoteName, inFile, outFile, cb, usual) {
    // An installer on this TV that signs itself (#215) gets the package as it is. When it is not
    // reached and this TV holds certificates of its own, the package is signed here after all.
    var plug = usual ? null : iplugTakes(entry, remoteName, inFile);
    if (plug && plug.err) { log('install: ' + plug.err.message); return cb(plug.err); }
    if (plug) return installByPlugin(entry, plug.type, inFile, outFile, cb, function () { signAndInstall(entry, remoteName, inFile, outFile, cb, true); });
    var store = loadCerts(), remembered = entry.packageId ? certByPackage()[entry.packageId] : null;
    if (!certs.order(store).length) { var none = coded('NO_CERT', 'No signing certificate available on this TV yet (#844 cert hand-over).'); log('install: ' + none.message); return cb(none); }
    // TV-Store's own package: only the certificate this copy was installed with can update it, and
    // a wrong one costs the running TV-Store (selfupdate.js), so no level wish and no rotation.
    var own = entry.self ? selfupdate.signer(certs.order(store), ownAuthors()) : null;
    if (own && own.missing) {
        var gone = coded('SELF_CERT_MISSING', 'TV-Store on this TV was installed with a certificate this TV does not hold (it holds ' + certs.order(store).map(certLabel).join(', ') + '), so it cannot update itself: the TV would close TV-Store and then refuse the update. Update it from Apps2Samsung on a phone or PC (On the TV, Update) and arm it again.');
        log('self-update: none of the certificates on this TV installed this copy; not installing');
        return cb(gone);
    }
    if (own) log('self-update: this copy was installed with ' + certLabel(own.cert) + '; signing the update with it');
    else if (entry.self) log('self-update: signing with the usual first choice');
    var lvl = own ? {} : wantedLevel(entry, store, remembered);
    if (lvl.missing) { var miss = missingLevel(lvl.want, store); log('install: ' + lvl.why + ', but the TV holds no ' + levelName(lvl.want) + ' certificate; not installing'); return cb(miss); }
    if (lvl.want || lvl.prefer) log('install: signing with a ' + levelName(lvl.want || lvl.prefer) + ' certificate: ' + lvl.why);
    var tries = own ? [own.cert] : certs.order(store, remembered, lvl.want, lvl.prefer), tried = [], i = 0, mismatch = null;
    function finish(err, r) { try { fs.unlinkSync(inFile); } catch (e) {} try { fs.unlinkSync(outFile); } catch (e) {} cb(err, r); }
    removeOld(entry, function (err) { if (err) { log('install: ' + err.message); return cb(err); } (function attempt() {
        var cert = tries[i++], started = Date.now();
        tried.push(cert);
        if (entry.self) entry.selfCert = cert.name;
        signer.signFile(inFile, outFile, cert, function (err) {
            if (err) { log('install: ' + err.message); return tried.length > 1 ? finish(err) : cb(err); }
            var size = fs.statSync(outFile).size;
            log('install: signed with ' + certLabel(cert) + ' in ' + Math.round((Date.now() - started) / 1000) + ' s, ' + size + ' bytes');
            installSigned(entry, remoteName, outFile, size, function (err, out, via) {
                        // An installer plugin that names the mismatch in a code instead of the TV's words.
                        if (err && err.code === 'CERT_MISMATCH' && via === 'plugin') {
                            mismatch = { code: 'CERT_MISMATCH', message: err.message };
                            if (i < tries.length) { log('install: the copy signed with ' + certLabel(cert) + ' was refused (another certificate installed it); trying ' + certLabel(tries[i])); return attempt(); }
                        }
                        if (err) return finish(err);
                        // The installer's own words say whether it worked, whichever way the package
                        // reached it ("install failed[118, -12], reason: ..." on a refused package,
                        // "download failed[116]" when it could not even take the package in, #129).
                        var failed = refusals.FAILED.exec(out);
                        if (failed) {
                            var r = refusals.refusal(failed[1], failed[2], entry);
                            if (r.code === 'CERT_MISMATCH') mismatch = r;
                            if ((r.code === 'CERT_MISMATCH' || r.code === 'CERT_REJECTED') && i < tries.length) {
                                log('install: the TV refused the copy signed with ' + certLabel(cert) + (r.code === 'CERT_MISMATCH' ? ' (another certificate installed it)' : ' (' + (failed[2] || failed[1]).trim() + ')') + '; trying ' + certLabel(tries[i]));
                                return attempt();
                            }
                            if (mismatch) r = { code: 'CERT_MISMATCH', message: mismatch.message + ' None of the ' + tried.length + ' ' + (lvl.want ? levelName(lvl.want) + ' ' : '') + 'certificate' + (tried.length === 1 ? '' : 's') + ' on this TV (' + tried.map(certLabel).join(', ') + ') is the one it was installed with: ' + (lvl.want ? 'it was installed with another certificate, so let TV-Store remove the old copy and install it again signed ' + levelName(lvl.want) + '.' : 'arm this TV from the phone or PC that installed it, or let TV-Store remove the old copy.') };
                            return finish(coded(r.code, r.message));
                        }
                        rememberCert(entry.packageId, cert.id);
                        finish(null, { reply: out, certificate: cert.name, level: cert.level, via: via, installTarget: via === 'was9013' ? 'usb' : 'internal', usbConfirmed: via === 'was9013' ? entry.usbConfirmed === true : null, usbUnlisted: via === 'was9013' ? entry.usbUnlisted === true : null, usbOnDrive: via === 'was9013' && entry.usbUnlisted ? entry.usbOnDrive === true : null });
            });
        });
    })(); });
}

// A signed package to the TV's installer (#57): wascmd first when this TV lets the service run it,
// else (or when wascmd never got to install: not found, refused under the service's label, "cannot
// working in released image", said nothing) over sdbd as before. cb(err, out, via) with out the
// installer's own reply, read by the caller the same way for both. The marker is on from before
// the first process starts (the usage probe, once) until wascmd answered (#67, #68); a spawn that
// fails outright is remembered, so the next install and the next start skip wascmd without a fork.
function installSigned(entry, remoteName, outFile, size, cb) {
    var id = entry.appId || entry.packageId || '';
    clearStaging(STAGING, Date.now());
    if (storageLine(entry.storage)) log('install: the TV says about its storage: ' + storageLine(entry.storage) + '; the package is ' + mb(size));
    // A USB drive asked for (#195): the TV's 9013 WAS daemon is the only installer that takes a
    // destination. It is tried first; when it does not take the package the app still installs on the
    // TV's own storage through wascmd or sdbd, so a model that refuses the channel is not left stuck.
    // A .tpk goes the same way, with the same appType as a .wgt (TPK_TYPES); a set that does not take
    // it installs it on its own storage like any other refusal.
    if (entry.installPath && usbWanted() && !entry.self) {
        var isWgt = /\.wgt$/i.test(remoteName), types = isWgt ? [0] : TPK_TYPES;
        log('install: handing to the TV\'s 9013 installer for the USB drive ' + entry.installPath + (isWgt ? '' : ' (a .tpk, appType ' + types.join(' then ') + ')'));
        var usbStarted = Date.now();
        // The file is handed over under its own kind of name. Every work file here is called
        // *.signed.wgt, a .tpk too, and so a .tpk reached the TV's installer as a .wgt; the one .tpk
        // known to have landed on a drive (a tester's call by hand) was named .tpk. The name goes
        // back when the installer has answered, for whoever clears the work file after.
        var packet = outFile;
        if (!isWgt && /\.wgt$/i.test(outFile)) {
            packet = outFile.replace(/\.wgt$/i, '.tpk');
            try { fs.renameSync(outFile, packet); } catch (e) { log('install: the .tpk could not be given a .tpk name (' + (e.code || e.message) + '); handed over as ' + path.basename(outFile)); packet = outFile; }
        }
        log('install: the file handed to the TV\'s installer is ' + path.basename(packet) + ', for the app id ' + id);
        return was9013.installApp(id, packet, entry.installPath, function (err, verdict, body, confirmed, how) {
            if (packet !== outFile) { try { fs.renameSync(packet, outFile); } catch (e) {} }
            logv('timing: 9013 installApp took ' + (Date.now() - usbStarted) + ' ms');
            if (how) log('install: 9013 took its answer from appType ' + how.appType + ', the package read ' + (how.direct ? 'from the drive itself' : 'from a copy in /tmp'));
            if (err && err.code === 'NOT_ON_DRIVE') { entry.usbFailed = true; log('install: ' + err.message); return cb(driveOnlyGate({ installPath: entry.installPath, name: entry.name, file: entry.file })); }
            // The daemon's answer is what the first testers send back, so the log keeps a good part of it.
            var said = String(body || '').replace(/\s+/g, ' ').trim().slice(0, 600) || 'nothing';
            // A refusal in the installer's usual words ("install failed[118, -12]") is read by the
            // caller like any other, certificate retry included. One in other words says nothing the
            // caller can read, so the TV's own storage is tried instead of calling it installed.
            if (!err && verdict === 'ok') {
                INSTALLER_LAST = 'was9013';
                entry.usbConfirmed = confirmed === true;
                entry.usbUnlisted = !!(how && how.platform);
                if (entry.usbUnlisted) {
                    log('install: 9013, the TV\'s package manager has ' + id + ' now and did not before, so it is installed, though the TV\'s list does not show it. Where it is: ' + (how.place || 'no place given') + (usbPlace(how.place) ? ', on the USB drive' : ''));
                    entry.usbOnDrive = !!usbPlace(how.place);
                    return cb(null, body, 'was9013');
                }
                log('install: 9013 reply (' + (confirmed ? 'ok, the app is in the TV\'s list' : 'the TV took the request, and that is all TV-Store knows: the app was on the TV already or the list could not be read, so nothing shows whether it was installed or where') + '): ' + said);
                if (!confirmed) usbWhereNow(id, entry.name || entry.file || id);
                return cb(null, body, 'was9013');
            }
            if (!err && verdict === 'refused' && refusals.FAILED.test(String(body || ''))) {
                INSTALLER_LAST = 'was9013';
                log('install: 9013 reply (refused): ' + said);
                return cb(null, body, 'was9013');
            }
            // The drive was asked for and the TV's installer did not put the app on it. It stops here:
            // going on to the TV's own storage is not what was asked, and on a full TV it took the
            // last room there. The person picks TV storage on the app's page when that is what they want.
            entry.usbFailed = true;
            var why = err ? err.message : verdict === 'unusable' && /"rsp"\s*:\s*0/.test(said) ? 'the TV took the request, but the app never showed up in its list' : 'the TV\'s installer answered: ' + said.slice(0, 200);
            log('install: the 9013 USB install did not take (' + (err ? err.message : verdict + ', said: ' + said) + '); not installed, the TV\'s own storage is not tried unasked');
            var pm = platformApp(id);
            log('install: after the try, the TV\'s package manager ' + (!pm.known ? 'could not be asked (' + (pm.why || 'no answer') + ')' : pm.has ? 'has ' + id + ' (' + (pm.place || 'no place given') + ')' + (how && how.hadBefore ? ', as it did before the try' : '') : 'does not have ' + id));
            if (how && how.hadBefore) {
                return cb(coded('USB_FAILED', (entry.name || entry.file || id) + ' is already on this TV in a state its app list does not show, so TV-Store cannot tell whether this install changed anything. '
                    + 'Remove it first with Apps2Samsung (TV toolbox, Not in the TV\'s list, Uninstall), then install again.'));
            }
            logDrives('install: after the try, ');
            var tvSaid = tvLogAbout(id);
            if (tvSaid) log('install: ' + tvSaid);
            // A big app on a slow drive can land after TV-Store stopped waiting: keep looking, for the log.
            var never = !err && verdict === 'unusable';
            if (never) watchLate(id, entry.name || entry.file || id);
            // The ids the TV's list holds now: shows an app that did arrive under another id than the one looked for.
            was9013.getAppList(function (e2, st2, b2) { log('install: after the try, the TV\'s list holds: ' + (e2 ? 'no answer (' + e2.message + ')' : (was9013.appIds(b2).join(', ') || 'no app ids')) + '; looked for ' + id); });
            return cb(coded('USB_FAILED', (entry.name || entry.file || id) + ' was not installed: the TV did not put it on the USB drive (' + why + '). Nothing changed on the TV. '
                + (never ? 'The TV may still be busy with it: a large app on a slow drive can take longer than TV-Store waits, so look under On the TV in a few minutes before trying again. ' : '')
                + 'To install it on the TV itself, choose TV storage on its page and install again.'));
        }, { driveOnly: true, platform: platformApp, appTypes: types, confirmMs: was9013.waitFor(size), log: function (m) { log('install: 9013 ' + m); },
             // The sheet counts down from this line's number (app.js pollLog), for the first wait and for each longer one.
             onWait: function (ms, plan, busy) {
                 if (busy) return log('install: the TV\'s installer is still at work (' + busy.slice(0, 6).join(', ') + (busy.length > 6 ? ', ...' : '') + '), so still waiting for the app to show up in the TV\'s list, up to ' + Math.round(ms / 1000) + ' s more');
                 log('install: waiting for the app to show up in the TV\'s list, up to ' + Math.round(ms / 1000) + ' s (the package is ' + mb(size) + ', read ' + (plan && plan.direct ? 'from the drive' : 'from a copy in /tmp') + ')');
             } });
    }
    viaPlugin();
    // An installer on this TV that carries signed packages (#215), before the TV's own ways.
    function viaPlugin() {
        if (!iplugOn() || IPLUG.info.signs || entry.self) return viaInternal();
        carryByPlugin(entry, remoteName, outFile, function (err, out, via) { cb(err, out, via || 'plugin'); }, viaInternal);
    }
    function viaInternal() {
    if (wascmdWanted() && !entry.self) {
        log('install: handing to wascmd on the TV itself (' + wascmd.path + ', no sdbd and no Host PC IP involved)');
        var wasStarted = Date.now();
        markWascmd(true);
        return wascmdUsageOnce(function () { wascmd.run(id, outFile, function (err, out, code) {
            markWascmd(false);
            logv('timing: wascmd took ' + (Date.now() - wasStarted) + ' ms');
            var said = String(out || '').replace(/\s+/g, ' ').trim();
            var verdict = err ? 'error' : wascmd.interpret(out);
            if (verdict === 'ok' || verdict === 'refused') {
                INSTALLER_LAST = 'wascmd';
                log('install: wascmd reply: ' + said.slice(0, 200));
                return cb(null, out, 'wascmd');
            }
            log('install: wascmd did not install (' + (err ? err.message : 'exit ' + code + (said ? ', said: ' + said.slice(0, 200) : ', said nothing')) + '); falling back to sdbd');
            if (err && err.code && err.code !== 'TIMEOUT') wascmdOff(err.message);
            viaSdb();
        }); });
    }
    viaSdb();
    function viaSdb() {
        connectSdb(sdbHosts(), function (err, c) {
            if (err) return cb(err);
            var remote = STAGING + '/' + remoteName, fd;
            try { fd = fs.openSync(outFile, 'r'); } catch (e) { c.end(); return cb(e); }
            log('install: pushing to ' + remote);
            var pushStarted = Date.now();
            c.push(remote, { size: size, read: function (off, len) { return zip.readAt(fd, off, len); } }, function (err) {
                try { fs.closeSync(fd); } catch (e) {}
                if (err) { c.end(); removeStaged(remote, 'the push failed (' + String(err.message || err).slice(0, 80) + ')'); return cb(err); }
                logv('timing: push took ' + (Date.now() - pushStarted) + ' ms');
                var installStarted = Date.now();
                // TV-Store's own package: the installer is expected to stop this service from here
                // on. The marker and the log line are on disk before the command goes out.
                if (entry.self) { writeSelfMark(entry); log('self-update: sending vd_appinstall; the installer stops TV-Store now. Open TV-Store again in a minute'); }
                c.shell('0 vd_appinstall ' + id + ' ' + remote, function (err, out) {
                    c.end();
                    // The pushed copy is of no use once the installer answered. Whether this service may
                    // remove it differs per set; when it may not, the file stays as it always did.
                    if (!entry.self) fs.unlink(remote, function (e) { logv('install: the pushed copy in the staging folder ' + (e ? 'stays (' + e.code + ')' : 'is removed')); });
                    // Still running: a refusal or a lost connection means nothing was replaced, so the
                    // marker goes; "install completed" keeps it, for the next start to confirm the version.
                    if (entry.self) {
                        var refused = !!err || refusals.FAILED.test(out);
                        if (refused) clearSelfMark();
                        log('self-update: still running after vd_appinstall ' + (err ? 'failed: ' + err.message : refused ? 'refused it' : 'answered; TV-Store may still be restarted'));
                        if (!refused) selfSurvived();
                    }
                    if (err) return cb(err);
                    INSTALLER_LAST = 'sdb';
                    logv('timing: vd_appinstall took ' + (Date.now() - installStarted) + ' ms');
                    log('install: vd_appinstall reply: ' + out.replace(/\s+/g, ' ').slice(0, 200));
                    cb(null, out, 'sdb');
                });
            });
        });
    }
    }
}

// The signed catalog, fetched and verified, cached for 10 minutes (the workflow publishes every
// 30). A download URL is installable only when this lists it.
// Requests that arrive while a fetch is running wait for that one.
var CATALOG_WAITING = null;
function withCatalog(cb, fresh) {
    if (CATALOG && !fresh && Date.now() - CATALOG.at < 10 * 60 * 1000) return cb(null, CATALOG);
    if (CATALOG_WAITING) return CATALOG_WAITING.push(cb);
    CATALOG_WAITING = [cb];
    function done(err, cat) { var w = CATALOG_WAITING; CATALOG_WAITING = null; w.forEach(function (f) { f(err, cat); }); }
    get(CATALOG_URL, function (err, buf) {
        if (err) return done(err);
        var cat;
        try { cat = catalogTrust.verify(buf, CATALOG_KEY_PEM); }
        catch (e) { log('catalog: ' + e.message); return done(e); }
        cat.at = Date.now(); CATALOG = cat;
        log('catalog: signature ok, generated ' + cat.catalog.generatedAt + ', ' + Object.keys(cat.index).length + ' files, ' + Object.keys(cat.icons).length + ' icons');
        if (cat.newer) log('catalog: format version ' + cat.newer + ', this TV-Store knows ' + catalogTrust.KNOWN_SCHEMA + ': update TV-Store');
        cat.id = 'official'; cat.label = 'the signed catalog';
        pruneIcons();
        done(null, cat);
    });
}

// The texts in another language (docs/translations.md, lang.js): published next to the catalog and
// signed with its key, kept on the TV, with the files this TV-Store was built with underneath.
var LANG_URL = process.env.hasOwnProperty('A2S_LANG_URL') ? process.env.A2S_LANG_URL : 'https://apps2samsung.com/catalog/lang';
var lang = langMod.create({ dir: DATA_DIR ? path.join(DATA_DIR, 'lang') : null, base: LANG_URL, key: CATALOG_KEY_PEM, get: get, bundled: langBundled, log: log, logv: logv });

// App icons (#66): fetched like a package, kept only when they hash to what the signed catalog
// says, cached in the data folder, served at GET /icon/<sha256>. See icons.js.
var icons = iconsMod.create({ dir: DATA_DIR ? path.join(DATA_DIR, 'icons') : null, get: get, withCatalog: withIconIndex, log: log, logv: logv });
// The icons the official catalog and every repository that verified name, hash -> URL. The official
// catalog failing leaves the repositories' icons, and the other way round.
function withIconIndex(cb) {
    withCatalog(function (err, cat) {
        var all = {}, k;
        if (cat) for (k in cat.icons) if (cat.icons.hasOwnProperty(k)) all[k] = cat.icons[k];
        withSources(false, function (list) {
            list.forEach(function (r) { if (r.verified) for (var h in r.verified.icons) if (r.verified.icons.hasOwnProperty(h) && !all.hasOwnProperty(h)) all[h] = r.verified.icons[h]; });
            if (err && !Object.keys(all).length) return cb(err);
            cb(null, { icons: all });
        });
    });
}
// Drops cached icons nothing names any more, once the official catalog and every enabled repository
// had a go: one that has not loaded yet would otherwise lose its icons at every start.
function pruneIcons() {
    if (!CATALOG) return;
    var all = {}, k;
    for (k in CATALOG.icons) if (CATALOG.icons.hasOwnProperty(k)) all[k] = true;
    for (var i = 0; i < SOURCES.length; i++) {
        if (!SOURCES[i].enabled) continue;
        var st = SOURCE_STATE[SOURCES[i].repositoryId];
        if (!st) return;
        if (st.verified) for (k in st.verified.icons) if (st.verified.icons.hasOwnProperty(k)) all[k] = true;
    }
    icons.prune(all);
}

// ---- independent repositories (#82) ----------------------------------------------------------------
// Signed repositories next to the official catalog, Cydia-style. repos.js has the trust model: a
// source reaches the TV only from Apps2Samsung (Send sources to TV), with the fingerprint of the key
// the user approved there, and the person at the TV confirms it once more; every manifest is
// checked against that fingerprint, its repository id, its age, and the last one accepted from it
// (no rollback). Kept in the data folder next to the other settings:
//   { url, repositoryId, fingerprint, name, maintainer, publicKeyPem, enabled, addedAt,
//     lastGeneratedAt, lastOkAt, lastError, lastErrorReason, lastErrorAt }
// A source that fails says why and drops out; the official catalog and the others carry on.
var SOURCES_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-sources.json') : null;
var SOURCES = [];
try {
    if (SOURCES_FILE && fs.existsSync(SOURCES_FILE)) {
        var sf = JSON.parse(fs.readFileSync(SOURCES_FILE, 'utf8'));
        (sf && Array.isArray(sf.sources) ? sf.sources : []).forEach(function (s) {
            var n = repos.normalizeSource(s);
            if (!n.source) return log('sources: dropping a stored source that is not valid (' + n.error + ')');
            var e = n.source;
            ['maintainer', 'addedAt', 'lastGeneratedAt', 'lastOkAt', 'lastError', 'lastErrorReason', 'lastErrorAt'].forEach(function (k) { if (typeof s[k] === 'string') e[k] = s[k]; });
            e.enabled = s.enabled !== false;
            SOURCES.push(e);
        });
    }
} catch (e) { log('sources: cannot read ' + SOURCES_FILE + ': ' + e.message); }
var SOURCE_STATE = {};     // repositoryId -> { at, verified } or { at, error }
var SOURCE_WAITING = {};   // repositoryId -> callbacks waiting for the fetch that runs
var SOURCE_LIMIT = { maxBytes: repos.MAX_BYTES, deadlineMs: 60000 };
var SOURCE_TTL = 10 * 60 * 1000, SOURCE_FAIL_TTL = 2 * 60 * 1000;
function saveSources() {
    if (!SOURCES_FILE) return;
    try { fs.writeFileSync(SOURCES_FILE, JSON.stringify({ sources: SOURCES })); }
    catch (e) { log('sources: cannot save: ' + e.message); }
}
// ---- plugins (#206) ----------------------------------------------------------------------------------
// A plugin is a space of its own in the store, described by its maker in one JSON file (plugins.js
// has the format and the checks). Two kinds reach this TV: the ones the signed catalog lists (on
// until turned off), and the ones added by address from a phone or PC (off until the person at the
// TV has seen what they are and turned them on). The service fetches the file, and the script when
// it names one, because the screen's closed frame has no network; the screen draws the card and the
// space and is the only one that may change anything here (the page's token).
// The TV cannot check a server's certificate, so a plugin file is only as sure as the network it
// came over. That is why every field is checked and escaped, and why a script runs in a closed frame.
var PLUGINS_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-plugins.json') : null;
var PLUGIN_STATE = { added: [], off: {}, on: {}, installer: '' };   // added: [{ id, url }]; off: catalog ids turned off; on: added ids turned on; installer: the id of the installer on this TV that is turned on
try {
    if (PLUGINS_FILE && fs.existsSync(PLUGINS_FILE)) {
        var pf = JSON.parse(fs.readFileSync(PLUGINS_FILE, 'utf8'));
        if (pf && Array.isArray(pf.added)) PLUGIN_STATE.added = pf.added.filter(function (e) { return e && typeof e.id === 'string' && plugins.httpsUrl(e.url); }).map(function (e) { return { id: e.id, url: plugins.httpsUrl(e.url) }; });
        ['off', 'on'].forEach(function (k) { if (pf && pf[k] && typeof pf[k] === 'object') Object.keys(pf[k]).forEach(function (id) { if (pf[k][id] === true) PLUGIN_STATE[k][id] = true; }); });
        if (pf && typeof pf.installer === 'string') PLUGIN_STATE.installer = pf.installer;
    }
} catch (e) { log('plugins: cannot read ' + PLUGINS_FILE + ': ' + e.message); }
function savePlugins() {
    if (!PLUGINS_FILE) return;
    try { fs.writeFileSync(PLUGINS_FILE, JSON.stringify(PLUGIN_STATE)); }
    catch (e) { log('plugins: cannot save: ' + e.message); }
}
// ---- an installer on this TV (#215): the second kind of plugin -------------------------------------
// installerplugin.js has the protocol and the why. A program on this TV that answers it on
// /run/tv-store/installer.sock is listed under Settings, Plugins, off until the person at the TV
// turns it on. While it is on, installs go to it (unsigned when it signs itself, signed by this
// TV-Store when it only carries them), and removals and the app list too when it offers them.
// Which one is on is kept by its id: another program behind the socket is off until it is turned on.
// What is not reached falls back to the way it went before, so a stopped installer costs nothing.
var IPLUG = { checked: false, probing: false, last: 0, info: null, error: null, ownsSelf: false, busy: 0, waiting: [] };
var IPLUG_GAP = 15000;
function iplugOn() { return !!(IPLUG.info && PLUGIN_STATE.installer && PLUGIN_STATE.installer === IPLUG.info.id); }
function iplugSigns() { return iplugOn() && IPLUG.info.signs; }
function iplugCan(method) { return iplugOn() && IPLUG.info.methods.indexOf(method) >= 0; }
function iplugStatus() {
    var i = IPLUG.info;
    if (!i) return { present: false, on: false, error: IPLUG.error, socket: installerplugin.socket || null };
    return { present: true, on: iplugOn(), error: null, socket: installerplugin.socket, id: i.id, name: i.name, by: i.by, version: i.version, about: i.about,
             signs: i.signs, levels: i.levels, prompts: i.prompts, types: i.types, methods: i.methods, maxBytes: i.maxBytes, ownCopy: i.signs ? iplugOwnsSelf() : null };
}
// Asks who listens, once at a time: cb() when the answer is in IPLUG.
function iplugProbe(cb) {
    if (cb) IPLUG.waiting.push(cb);
    if (IPLUG.probing) return;
    function done(info, why, silent) {
        // An installer that is busy with an install may not answer a second question in time:
        // one that was there and only stays silent is kept as it was.
        if (silent && IPLUG.info) { info = IPLUG.info; why = null; }
        var was = IPLUG.info ? IPLUG.info.id + ' ' + IPLUG.info.version : '', wasWhy = IPLUG.error, hadAuthor = IPLUG.info ? IPLUG.info.author : null;
        IPLUG.probing = false; IPLUG.checked = true; IPLUG.last = Date.now(); IPLUG.info = info; IPLUG.error = why;
        // Which certificate installed the running copy is read once per installer, not per look.
        if (!info || !info.author) IPLUG.ownsSelf = false;
        else if (info.author !== hadAuthor) IPLUG.ownsSelf = ownAuthors().indexOf(info.author) >= 0;
        var now = info ? info.id + ' ' + info.version : '';
        if (now !== was) log('plugins: ' + (info ? 'an installer on this TV answers on ' + installerplugin.socket + ': ' + info.name + (info.version ? ' ' + info.version : '') + (info.by ? ' by ' + info.by : '') + ' (' + info.id + '), ' + (info.signs ? 'signs itself (' + info.levels.map(levelName).join(', ') + ')' : 'takes packages this TV-Store signed') + (info.prompts ? ', asks on the TV per install' : '') + ', offers ' + info.methods.join(', ') + '; ' + (iplugOn() ? 'it is on' : 'off until it is turned on under Settings, Plugins') : 'the installer on this TV no longer answers; installs go the usual way'));
        if (why && why !== wasWhy) log('plugins: what listens on ' + installerplugin.socket + ' is not an installer TV-Store can use: ' + why);
        var w = IPLUG.waiting; IPLUG.waiting = [];
        w.forEach(function (f) { try { f(); } catch (e) {} });
    }
    var there = installerplugin.present();
    if (!there.ok) return done(null, there.why);
    IPLUG.probing = true;
    installerplugin.hello(function (err, info) { done(err ? null : info, err ? err.message : null, !!(err && err.code === 'INSTALLER_SILENT')); });
}
// One call to the installer that is on. While one runs nobody asks it who it is (a second question
// may wait behind the first); one that was not reached is looked at again afterwards.
function iplugDo(method, o, cb) {
    var i = IPLUG.info;
    IPLUG.busy++;
    function done(err, r) { IPLUG.busy--; if (err && err.transport && !IPLUG.busy) iplugProbe(); cb(err, r); }
    if (method === 'list') return installerplugin.list(i, done);
    installerplugin[method](i, o, done);
}
// Before an answer that depends on it: the first look waits, a later one is refreshed on the side.
function iplugChecked(cb) {
    if (!IPLUG.checked) return iplugProbe(cb);
    if (!IPLUG.busy && Date.now() - IPLUG.last > IPLUG_GAP) iplugProbe();
    cb();
}
// Whether the running TV-Store was installed with the installer's own certificate: only then may
// its update go through that installer. The TV stops TV-Store before it looks at the certificate
// (selfupdate.js), so a wrong one would cost the running copy.
function iplugOwnsSelf() { return !!(IPLUG.info && IPLUG.ownsSelf); }
function iplugType(entry, remoteName) { var n = String(remoteName || entry.file || ''); return entry.kind === 'tpk' || entry.kind === 'wgt' || entry.kind === 'apk' ? entry.kind : /\.tpk$/i.test(n) ? 'tpk' : /\.apk$/i.test(n) ? 'apk' : 'wgt'; }
// Whether an Android app can be installed here at all: only through an installer that takes one.
function iplugApk() { return iplugOn() && IPLUG.info.types.indexOf('apk') >= 0; }
// Whether this install goes to the installer unsigned: null when it does not (the usual way then),
// { err } when it cannot be installed at all, { type } when it does.
function iplugTakes(entry, remoteName, inFile) {
    // An Android app (0.3.81): TV-Store cannot sign one, so it goes as it is to an installer that
    // takes it, whether that installer signs Tizen packages or not, and nowhere else.
    if (iplugType(entry, remoteName) === 'apk') {
        if (!iplugApk()) return { err: coded('APK_NEEDS_INSTALLER', 'An Android app (.apk) can only be installed through an installer on this TV that takes Android apps. ' + (iplugOn() ? IPLUG.info.name + ' does not.' : 'None is turned on: see Settings, Plugins.')) };
        var apkSize = 0;
        try { apkSize = fs.statSync(inFile).size; } catch (e) {}
        if (IPLUG.info.maxBytes && apkSize > IPLUG.info.maxBytes) return { err: coded('TOO_LARGE', (entry.name || entry.file || 'This app') + ' is ' + mb(apkSize) + ', and ' + IPLUG.info.name + ' takes packages up to ' + mb(IPLUG.info.maxBytes) + '.') };
        return { type: 'apk' };
    }
    if (!iplugSigns()) return null;
    var i = IPLUG.info, type = iplugType(entry, remoteName), mine = haveCerts();
    // A USB drive asked for needs the TV's 9013 installer and a copy signed here.
    if (entry.installPath && usbWanted() && !entry.self && mine) return null;
    if (entry.self && !iplugOwnsSelf()) {
        if (mine) { log('self-update: this copy of TV-Store was not installed by ' + i.name + '; its update is signed here and goes the usual way'); return null; }
        return { err: coded('SELF_CERT_MISSING', 'TV-Store on this TV was not installed by ' + i.name + ', and this TV holds no signing certificate of its own, so it cannot update itself: the TV would close TV-Store and then refuse the update. Update it the way it was installed.') };
    }
    if (i.types.indexOf(type) < 0) {
        if (mine) { log('install: ' + i.name + ' does not take a .' + type + '; signing it here instead'); return null; }
        return { err: coded('INSTALLER_REFUSED', i.name + ' does not install .' + type + ' packages, and this TV holds no signing certificate of its own to install it another way.') };
    }
    var size = 0;
    try { size = fs.statSync(inFile).size; } catch (e) {}
    if (i.maxBytes && size > i.maxBytes) {
        if (mine) { log('install: the package (' + mb(size) + ') is larger than ' + i.name + ' takes (' + mb(i.maxBytes) + '); signing it here instead'); return null; }
        return { err: coded('TOO_LARGE', (entry.name || entry.file || 'This app') + ' is ' + mb(size) + ', and ' + i.name + ' takes packages up to ' + mb(i.maxBytes) + '.') };
    }
    return { type: type };
}
// A package to an installer that signs itself: as it was downloaded, no certificate of this TV-Store's.
function installByPlugin(entry, type, inFile, outFile, cb, usual) {
    var i = IPLUG.info;
    function finish(err, r) { try { fs.unlinkSync(inFile); } catch (e) {} try { fs.unlinkSync(outFile); } catch (e) {} cb(err, r); }
    removeOld(entry, function (err) {
        if (err) { log('install: ' + err.message); return cb(err); }
        if (entry.self) { entry.selfCert = i.name; writeSelfMark(entry); log('self-update: handing TV-Store to ' + i.name + '; the installer stops TV-Store now. Open TV-Store again in a minute'); }
        log('install: handing to ' + i.name + ' on this TV, which ' + (type === 'apk' ? 'makes a Tizen package of the Android app' : 'signs it itself') + (i.prompts ? ' and asks on the TV first' : ''));
        var started = Date.now();
        iplugDo('install', { path: inFile, type: type, packageId: entry.packageId, appId: entry.appId, name: entry.name || entry.file, version: entry.toVersion || entry.version, signed: false }, function (err, r) {
            logv('timing: the installer plugin took ' + (Date.now() - started) + ' ms');
            if (entry.self) { if (err) clearSelfMark(); log('self-update: still running after ' + i.name + (err ? ' failed: ' + err.message : ' answered')); if (!err) selfSurvived(); }
            if (err && err.transport) {
                if (!entry.self && type !== 'apk' && haveCerts()) { log('install: ' + err.message + '; signing it here and going the usual way'); return usual(); }
                log('install: ' + err.message + '; nothing was installed');
                return entry.self ? finish(err) : cb(err);
            }
            if (err) return finish(err);
            INSTALLER_LAST = 'plugin';
            log('install: installer plugin reply: ' + i.name + ' installed ' + (r.package || entry.packageId || entry.file) + (r.version ? ' ' + r.version : '') + (r.log ? ': ' + shortReply(r.log) : ''));
            // An Android app gets its package id from the installer: the file itself names none TV-Store reads.
            if (type === 'apk' && r.package && tvapps.SAFE_ID.test(r.package)) entry.packageId = r.package;
            finish(null, { reply: r.log || 'installed', certificate: i.name, level: i.levels.indexOf('partner') >= 0 ? 'partner' : 'public', via: 'plugin', plugin: i.id, installTarget: 'internal', usbConfirmed: null, packageId: entry.packageId || '', version: r.version || '' });
        });
    });
}
// A package this TV-Store signed, to an installer that only carries it: cb(err, out, via) as
// installSigned gives it, or usual() when the installer was not reached.
function carryByPlugin(entry, remoteName, outFile, cb, usual) {
    var i = IPLUG.info, type = iplugType(entry, remoteName);
    if (i.types.indexOf(type) < 0) { log('install: ' + i.name + ' does not take a .' + type + '; going the usual way'); return usual(); }
    log('install: handing the signed package to ' + i.name + ' on this TV' + (i.prompts ? ', which asks on the TV first' : ''));
    var started = Date.now();
    iplugDo('install', { path: outFile, type: type, packageId: entry.packageId, appId: entry.appId, name: entry.name || entry.file, version: entry.toVersion || entry.version, signed: true }, function (err, r) {
        logv('timing: the installer plugin took ' + (Date.now() - started) + ' ms');
        if (err && err.transport) { log('install: ' + err.message + '; going the usual way'); return usual(); }
        if (err) return cb(err);
        INSTALLER_LAST = 'plugin';
        log('install: installer plugin reply: ' + i.name + ' installed ' + (r.package || entry.packageId || entry.file) + (r.log ? ': ' + shortReply(r.log) : ''));
        cb(null, r.log || 'installed', 'plugin');
    });
}
// Settings, Plugins turns it on or off: cb(err, status).
function iplugSwitch(on, cb) {
    if (!on) {
        if (PLUGIN_STATE.installer) log('plugins: the installer ' + PLUGIN_STATE.installer + ' was turned off on the TV; installs go the usual way');
        PLUGIN_STATE.installer = ''; savePlugins();
        return cb(null, iplugStatus());
    }
    iplugProbe(function () {
        if (!IPLUG.info) return cb(coded('INSTALLER_GONE', IPLUG.error ? 'What listens on this TV is not an installer TV-Store can use: ' + IPLUG.error : 'There is no installer on this TV (any more).'));
        PLUGIN_STATE.installer = IPLUG.info.id; savePlugins();
        log('plugins: the installer ' + IPLUG.info.name + ' (' + IPLUG.info.id + ') was turned on on the TV; installs' + (iplugCan('uninstall') ? ', removals' : '') + (iplugCan('list') ? ' and the app list' : '') + ' go through it');
        cb(null, iplugStatus());
    });
}
var PLUGIN_CACHE = {};     // url -> { at, plugin, script, error }
var PLUGIN_TTL = 10 * 60 * 1000, PLUGIN_FAIL_TTL = 2 * 60 * 1000, PLUGIN_MAX_ADDED = 12;
var PLUGIN_OFFERS = [];    // addresses typed on the phone page, for the screen to ask about
// One plugin file, and its script when it names one: cb(err, { plugin, script }). Kept for ten
// minutes, a failure for two, so a maker's change shows without a restart and a dead address is
// not asked again on every look.
function loadPlugin(u, fresh, cb) {
    var c = PLUGIN_CACHE[u];
    if (c && !fresh && Date.now() - c.at < (c.error ? PLUGIN_FAIL_TTL : PLUGIN_TTL)) return cb(c.error, c);
    function keep(err, plugin, script) { PLUGIN_CACHE[u] = { at: Date.now(), plugin: plugin || null, script: script || null, error: err || null }; cb(err || null, PLUGIN_CACHE[u]); }
    get(u, function (err, buf) {
        if (err) return keep(err);
        var plugin;
        try { plugin = plugins.check(buf, u); } catch (e) { return keep(e); }
        if (!plugin.script) return keep(null, plugin, null);
        get(plugin.script, function (err, js) {
            if (err) return keep(new Error('its script did not come: ' + err.message));
            keep(null, plugin, js.toString('utf8'));
        }, 0, { maxBytes: plugins.MAX_SCRIPT, deadlineMs: 30000 });
    }, 0, { maxBytes: plugins.MAX_FILE, deadlineMs: 30000 });
}
// What the screen gets of one plugin.
function publicPlugin(e, from, c) {
    var on = from === 'catalog' ? PLUGIN_STATE.off[e.id] !== true : PLUGIN_STATE.on[e.id] === true;
    return { id: e.id, url: e.url, domain: plugins.domainOf(e.url), from: from, on: on, plugin: c && c.plugin ? c.plugin : null,
             script: on && c && c.script ? c.script : null, hasScript: !!(c && c.plugin && c.plugin.script), error: c && c.error ? c.error.message : null };
}
// Every plugin this TV knows, the catalog's first: cb([{ id, url, from, on, plugin | null, script, error }]).
// A catalog that does not load takes its plugins with it; the added ones still come.
function withPlugins(fresh, cb) {
    withCatalog(function (err, cat) {
        var all = (err || !cat ? [] : plugins.listed(cat.catalog)).map(function (e) { return { e: e, from: 'catalog' }; }), ids = {};
        all.forEach(function (x) { ids[x.e.id] = true; });
        PLUGIN_STATE.added.forEach(function (e) { if (!ids[e.id]) { ids[e.id] = true; all.push({ e: e, from: 'user' }); } });
        var out = [], left = all.length;
        if (!left) return cb(out);
        all.forEach(function (x, i) {
            loadPlugin(x.e.url, fresh, function (err, c) {
                // The file must be the plugin the list names: another id under that address is not it.
                if (!err && c.plugin && c.plugin.id !== x.e.id) c = { plugin: null, script: null, error: new Error('the file at that address is the plugin "' + c.plugin.id + '", not "' + x.e.id + '"') };
                out[i] = publicPlugin(x.e, x.from, c);
                if (--left === 0) cb(out);
            });
        });
    });
}
// A plugin by address, for the question on the TV: cb(err, { plugin, hasScript, known, listed }).
function checkPlugin(b, cb) {
    var u = plugins.httpsUrl(b && b.url);
    if (!u) return cb(coded('BAD_PLUGIN', 'a plugin\'s address must start with https://'));
    loadPlugin(u, true, function (err, c) {
        if (err) return cb(coded(err.code || 'PLUGIN_UNREACHABLE', err.message));
        withCatalog(function (cerr, cat) {
            var inCatalog = (cerr || !cat ? [] : plugins.listed(cat.catalog)).some(function (e) { return e.id === c.plugin.id; });
            var known = PLUGIN_STATE.added.some(function (e) { return e.id === c.plugin.id; });
            cb(null, { plugin: c.plugin, hasScript: !!c.plugin.script, scriptBytes: c.script ? Buffer.byteLength(c.script) : 0, known: known, listed: inCatalog, url: u });
        });
    });
}
function addPlugin(b, cb) {
    checkPlugin(b, function (err, d) {
        if (err) return cb(err);
        if (d.listed) return cb(coded('PLUGIN_LISTED', d.plugin.name + ' is in the catalog already: turn it on under Settings, Plugins'));
        var had = PLUGIN_STATE.added.filter(function (e) { return e.id === d.plugin.id; })[0];
        if (!had && PLUGIN_STATE.added.length >= PLUGIN_MAX_ADDED) return cb(coded('PLUGIN_FULL', 'this TV keeps at most ' + PLUGIN_MAX_ADDED + ' added plugins: remove one first'));
        if (had) had.url = d.url; else PLUGIN_STATE.added.push({ id: d.plugin.id, url: d.url });
        // Added is not on: the person turns it on, after reading what it is.
        if (b.enable === true) PLUGIN_STATE.on[d.plugin.id] = true;
        savePlugins();
        log('plugins: ' + d.plugin.name + ' (' + d.plugin.id + ') added from ' + d.url + (d.hasScript ? ', with a script' : '') + (b.enable === true ? ', turned on' : ', off until turned on'));
        cb(null, d);
    });
}

function sourceById(id) { for (var i = 0; i < SOURCES.length; i++) if (SOURCES[i].repositoryId === id) return SOURCES[i]; return null; }
function sourceLabel(id) { if (!id || id === 'official') return 'the official catalog'; var s = sourceById(id); return s ? '‘' + (s.name || id) + '’' : id + ' (a source no longer on this TV)'; }
// What the page and Apps2Samsung get to see of a source: everything but the key itself.
function publicSource(s) {
    var st = SOURCE_STATE[s.repositoryId];
    return { url: s.url, repositoryId: s.repositoryId, fingerprint: s.fingerprint, name: s.name || s.repositoryId, maintainer: s.maintainer || '', domain: repos.hostOf(s.url),
             enabled: s.enabled, addedAt: s.addedAt || null, lastGeneratedAt: s.lastGeneratedAt || null, lastOkAt: s.lastOkAt || null,
             lastError: s.lastError || null, lastErrorReason: s.lastErrorReason || null, lastErrorAt: s.lastErrorAt || null,
             ok: !!(st && st.verified), apps: st && st.verified ? st.verified.manifest.providers.length : null };
}

// The public key of a source: the one Apps2Samsung handed over or the TV pinned before, else
// repository.pem next to the manifest, kept only when it hashes to the approved fingerprint.
function sourceKey(s, cb) {
    if (s.publicKeyPem) return cb(null, s.publicKeyPem);
    var ku = url.resolve(s.url, 'repository.pem');
    get(ku, function (err, buf) {
        if (err) return cb(new Error('could not fetch the repository key (' + err.message + ')'));
        var pem = buf.toString('utf8'), k = repos.keyInfo(pem);
        if (!k || k.fingerprint !== s.fingerprint) {
            var e = new Error('repository.pem next to the repository is not the key approved in Apps2Samsung' + (k ? ' (it is ' + k.fingerprint.slice(0, 16) + '…)' : '') + ': if the publisher changed keys, approve the new one in Apps2Samsung and send the source to this TV again');
            e.reason = 'fingerprint';
            return cb(e);
        }
        cb(null, pem);
    }, 0, { maxBytes: 64 * 1024, deadlineMs: 30000 });
}
// Fetch and verify one source, nothing stored: cb(err, verified) with verified.publicKeyPem.
function fetchSource(s, cb) {
    sourceKey(s, function (err, pem) {
        if (err) return cb(err);
        get(s.url, function (err, buf) {
            if (err) return cb(err);
            var v;
            try { v = repos.verify(buf, { publicKeyPem: pem, fingerprint: s.fingerprint, repositoryId: s.repositoryId, notBefore: s.lastGeneratedAt }); }
            catch (e) { return cb(e); }
            v.publicKeyPem = pem;
            cb(null, v);
        }, 0, SOURCE_LIMIT);
    });
}
// A stored source, fetched and verified, cached like the official catalog (a failure for 2 min);
// the outcome is written back to the store. cb({ verified } | { error }).
function loadSource(s, fresh, cb) {
    var id = s.repositoryId, st = SOURCE_STATE[id];
    if (st && !fresh && Date.now() - st.at < (st.verified ? SOURCE_TTL : SOURCE_FAIL_TTL)) return cb(st);
    if (SOURCE_WAITING[id]) return SOURCE_WAITING[id].push(cb);
    SOURCE_WAITING[id] = [cb];
    fetchSource(s, function (err, v) {
        var now = new Date().toISOString();
        if (sourceById(id) === s) {
            if (err) {
                s.lastError = err.message; s.lastErrorReason = err.reason || null; s.lastErrorAt = now;
                SOURCE_STATE[id] = { at: Date.now(), error: err };
                log('sources: ' + (s.name || id) + ' failed' + (err.reason ? ' [' + err.reason + ']' : '') + ': ' + err.message);
            } else {
                if (!s.lastGeneratedAt || Date.parse(v.generatedAt) > Date.parse(s.lastGeneratedAt)) s.lastGeneratedAt = v.generatedAt;
                s.publicKeyPem = v.publicKeyPem; s.name = v.repository.name; s.maintainer = v.repository.maintainer;
                s.lastOkAt = now; delete s.lastError; delete s.lastErrorReason; delete s.lastErrorAt;
                SOURCE_STATE[id] = { at: Date.now(), verified: v };
                log('sources: ' + s.name + ' (' + id + '): signature ok, generated ' + v.generatedAt + ', ' + Object.keys(v.index).length + ' files');
            }
            saveSources();
        }
        var w = SOURCE_WAITING[id]; delete SOURCE_WAITING[id];
        var out = err ? { error: err } : SOURCE_STATE[id] || { at: Date.now(), verified: v };
        w.forEach(function (f) { f(out); });
        pruneIcons();
    });
}
// Every enabled source, loaded side by side: cb([{ source, verified } | { source, error }]).
function withSources(fresh, cb) {
    var list = SOURCES.filter(function (s) { return s.enabled; }), out = [], left = list.length;
    if (!left) return cb([]);
    list.forEach(function (s, i) {
        loadSource(s, fresh, function (st) {
            out[i] = { source: s, verified: st.verified || null, error: st.error || null };
            if (--left === 0) cb(out);
        });
    });
}
// What an install from `source` may download: { id, label, index, levels }. No source, or
// 'official': the signed catalog, as before #82.
function trustFor(source, cb) {
    if (!source || source === 'official') return withCatalog(function (err, cat) { cb(err, cat); });
    var s = sourceById(String(source));
    if (!s) return cb(coded('UNKNOWN_SOURCE', 'that source is no longer on this TV; nothing is installed from it'));
    if (!s.enabled) return cb(coded('SOURCE_OFF', '‘' + (s.name || s.repositoryId) + '’ is turned off in Settings, Sources'));
    loadSource(s, false, function (st) {
        if (st.error) return cb(coded('SOURCE_FAILED', '‘' + (s.name || s.repositoryId) + '’ did not load, so nothing is installed from it: ' + st.error.message));
        var keys = {}, files = st.verified.files || {};
        for (var u in files) if (files.hasOwnProperty(u)) keys[u] = pkgid.key(s.url, files[u]);
        cb(null, { id: s.repositoryId, label: '‘' + (s.name || s.repositoryId) + '’', index: st.verified.index, levels: st.verified.levels, keys: keys });
    });
}

// Where each package TV-Store installed came from: packageId -> 'official' | repositoryId. An app
// without an entry that the TV lists counts as the official catalog's, as before #82.
var SOURCE_OF = null, SOURCE_OF_NAME = '.a2s-source-by-package.json';
function sourceOfPackage() {
    if (SOURCE_OF) return SOURCE_OF;
    try { SOURCE_OF = JSON.parse(fs.readFileSync(path.join(DATA_DIR, SOURCE_OF_NAME), 'utf8')) || {}; } catch (e) { SOURCE_OF = {}; }
    return SOURCE_OF;
}
// What a head said is under a package id on this TV (Apps2Samsung#1301): { packageId: { key, version } }.
// An app and its forks are built with one package id, and an Apps2Samsung from before 3.3.4 put
// every one of them under the id it had remembered for the first, so the original can sit under
// the id derived for a fork's file. Only the head that installed it has that written down. The
// page believes it while the TV still has that version under that id.
var TOLD = null, TOLD_NAME = '.a2s-told-apps.json', TOLD_MAX = 200;
function toldApps() {
    if (TOLD) return TOLD;
    try { TOLD = JSON.parse(fs.readFileSync(path.join(DATA_DIR, TOLD_NAME), 'utf8')) || {}; } catch (e) { TOLD = {}; }
    if (typeof TOLD !== 'object' || Array.isArray(TOLD)) TOLD = {};
    return TOLD;
}
// { apps: [{ packageId, catalogKey, version }] }: a catalogKey names the catalog file that is there
// ("owner/name/File.wgt", the key the rename ids are derived from); none takes the word back.
function takeTold(b, from) {
    var list = b && Array.isArray(b.apps) ? b.apps.slice(0, 50) : null, m = toldApps(), changed = 0;
    if (!list) return null;
    list.forEach(function (a) {
        var p = a && typeof a.packageId === 'string' ? a.packageId : '';
        if (!pkgid.isValidId(p) || p.length > 50) return;
        var key = typeof a.catalogKey === 'string' ? a.catalogKey.trim() : '', version = typeof a.version === 'string' ? a.version.trim().slice(0, 40) : '';
        if (!key || key.length > 300 || !version) {
            if (m.hasOwnProperty(p)) { delete m[p]; changed++; log('told: ' + from + ' took back what it said about ' + p); }
            return;
        }
        if (m.hasOwnProperty(p) && m[p].key === key && m[p].version === version) return;
        if (!m.hasOwnProperty(p) && Object.keys(m).length >= TOLD_MAX) return;
        m[p] = { key: key, version: version };
        changed++;
        log('told: ' + from + ' says ' + p + ' on this TV is ' + key + ' v' + version + ' (its own install record); held while the TV has that version there');
    });
    if (changed) saveTold();
    return { changed: changed, count: Object.keys(m).length };
}
function saveTold() { if (DATA_DIR) { try { fs.writeFileSync(path.join(DATA_DIR, TOLD_NAME), JSON.stringify(toldApps())); } catch (e) { log('told: cannot save it: ' + e.message); } } }
// TV-Store's own install went into a package id a head spoke about. The word is held "while the TV
// has that version there", so after an update of that same catalog file it would no longer count
// and the copy would read as the fork again, with the fork's update on offer. The same file: the
// word moves on to the new version. Another file (the fork itself, or a package sent in by hand):
// what the head said is no longer what is there, and it is dropped.
// entry: { packageId, url, derivedId, version }; derivedId is the id derived for the installed
// catalog file as the screen knows it, else it is looked up by the download address.
function toldAfterInstall(entry) {
    var p = entry && entry.packageId, m = toldApps();
    if (!p || !m.hasOwnProperty(p)) return;
    var version = typeof entry.version === 'string' ? entry.version.trim().slice(0, 40) : '';
    function settle(derived) {
        var was = m[p];
        if (!was) return;
        if (derived && version && derived === pkgid.derive(was.key)) {
            if (was.version === version) return;
            m[p] = { key: was.key, version: version };
            log('told: ' + p + ' is still ' + was.key + ' after the update here, now v' + version + ' (was v' + was.version + ')');
        } else {
            delete m[p];
            log('told: another package was installed under ' + p + ' here, so what was said about it (' + was.key + ' v' + was.version + ') no longer holds');
        }
        saveTold();
    }
    if (typeof entry.derivedId === 'string' && entry.derivedId) return settle(entry.derivedId);
    if (!entry.url) return settle('');
    pkgIds(function (ids) { settle(ids[entry.url] || ''); });
}
// For the page: package id -> { id: the id derived for the file that is there, version }.
function toldIds() {
    var m = toldApps(), out = {};
    Object.keys(m).forEach(function (p) { out[p] = { id: pkgid.derive(m[p].key), version: m[p].version }; });
    return out;
}
function saveSourceOf() { if (DATA_DIR) { try { fs.writeFileSync(path.join(DATA_DIR, SOURCE_OF_NAME), JSON.stringify(SOURCE_OF)); } catch (e) { log('sources: cannot save where apps came from: ' + e.message); } } }
function rememberSource(packageId, id) { if (!packageId) return; var m = sourceOfPackage(); if (m[packageId] === id) return; m[packageId] = id; saveSourceOf(); }
function forgetSource(packageId) { if (!packageId) return; var m = sourceOfPackage(); if (!m.hasOwnProperty(packageId)) return; delete m[packageId]; saveSourceOf(); }
// The source an install would replace: the one remembered, else the official catalog when the page
// says the TV has the package; null when it is not on the TV.
function installedFrom(entry) {
    if (!entry.packageId || !entry.installed) return null;
    return sourceOfPackage()[entry.packageId] || 'official';
}

// Settings and Apps2Samsung's Send sources to TV, both through the page (POST /sources/...):
// check one without keeping it, add it with the page's token, turn it off or on, remove it.
// { moved: true } is a source the signed official catalog names in moved_to (#82): its URL and
// fingerprint must be what the catalog says for some package, which stands in for the approval in
// Apps2Samsung, and its repository id comes from the manifest itself (moved_to carries none).
function checkSource(b, cb) {
    var moved = !!(b && b.moved === true);
    var n = repos.normalizeSource(b, { idFromManifest: moved });
    if (n.error) return cb(coded('BAD_SOURCE', n.error));
    var s = n.source;
    function go(vouched) {
        var had = s.repositoryId ? sourceById(s.repositoryId) : null;
        if (had && had.fingerprint === s.fingerprint) s.lastGeneratedAt = had.lastGeneratedAt;
        fetchSource(s, function (err, v) {
            if (err) { var e = coded('SOURCE_REFUSED', err.message); e.reason = err.reason || null; return cb(e); }
            if (!s.repositoryId) {
                s.repositoryId = v.repository.id;
                had = sourceById(s.repositoryId);
                if (had && had.fingerprint === s.fingerprint && had.lastGeneratedAt && Date.parse(v.generatedAt) < Date.parse(had.lastGeneratedAt)) {
                    var r = coded('SOURCE_REFUSED', 'the repository is from ' + v.generatedAt + ', older than the one already accepted (' + had.lastGeneratedAt + '): refused as a rollback'); r.reason = 'rollback'; return cb(r);
                }
            }
            v.vouched = vouched;
            cb(null, s, v, had);
        });
    }
    if (!moved) return go(null);
    withCatalog(function (err, cat) {
        if (err) return cb(coded('SOURCE_REFUSED', 'the official catalog did not load, so it cannot vouch for this source: ' + err.message));
        var pkgs = movedPackages(cat, s);
        if (!pkgs.length) return cb(coded('NOT_MOVED', 'the official catalog names no app that moved to this repository with this key'));
        go(pkgs);
    });
}
// The package ids the official catalog says moved to source s (same URL and key).
function movedPackages(cat, s) {
    var out = [], m = (cat && cat.moved) || {};
    for (var pkg in m) if (m.hasOwnProperty(pkg) && m[pkg].url === s.url && m[pkg].fingerprint === s.fingerprint) out.push(pkg);
    return out;
}
function describe(s, v, had) {
    var r = v.repository;
    return { url: s.url, repositoryId: s.repositoryId, fingerprint: s.fingerprint, domain: repos.hostOf(s.url), name: r.name, maintainer: r.maintainer, description: r.description || '', homepage: r.homepage || '',
             generatedAt: v.generatedAt, apps: v.manifest.providers.length, files: Object.keys(v.index).length, known: !!(had && had.enabled !== false), keyChanged: !!(had && had.fingerprint !== s.fingerprint),
             movedFrom: v.vouched || null };
}
// The package ids a verified repository lists.
function packagesIn(v) {
    var out = {};
    v.manifest.providers.forEach(function (p) { p.releases.forEach(function (r) { r.assets.forEach(function (a) { if (a.package_id) out[a.package_id] = true; }); }); });
    return out;
}
function addSource(b, cb) {
    checkSource(b, function (err, s, v, had) {
        if (err) { log('sources: refused ' + (b && b.url) + ': ' + err.message); return cb(err); }
        var at = new Date().toISOString();
        s.publicKeyPem = v.publicKeyPem; s.name = v.repository.name; s.maintainer = v.repository.maintainer;
        s.lastGeneratedAt = had && had.lastGeneratedAt && Date.parse(had.lastGeneratedAt) > Date.parse(v.generatedAt) ? had.lastGeneratedAt : v.generatedAt;
        s.lastOkAt = at; s.addedAt = had && had.addedAt || at; s.enabled = true;
        if (had) SOURCES[SOURCES.indexOf(had)] = s; else SOURCES.push(s);
        SOURCE_STATE[s.repositoryId] = { at: Date.now(), verified: v };
        saveSources();
        log('sources: ' + (had ? (had.fingerprint !== s.fingerprint ? 'updated (new key) ' : 'updated ') : 'added ') + s.name + ' (' + s.repositoryId + ', ' + repos.hostOf(s.url) + ', key ' + s.fingerprint.slice(0, 16) + '…), '
            + (v.vouched ? 'named by the official catalog as where ' + v.vouched.join(', ') + ' moved, ' : '') + 'confirmed on the TV; ' + Object.keys(v.index).length + ' files');
        // Moved apps (#82): their updates come from the new repository from now on, for each package the
        // official catalog says moved there, that it lists, and that came from the official catalog.
        var adopted = [];
        if (v.vouched) {
            var listed = packagesIn(v), m = sourceOfPackage();
            v.vouched.forEach(function (pkg) {
                if (!listed[pkg] || (m[pkg] && m[pkg] !== 'official')) return;
                rememberSource(pkg, s.repositoryId); adopted.push(pkg);
            });
            if (adopted.length) log('sources: updates of ' + adopted.join(', ') + ' come from ' + s.name + ' now (moved there, says the official catalog)');
        }
        var d = describe(s, v, had); d.adopted = adopted;
        cb(null, d);
    });
}
function pageToken(b) { return String((b && b.token) || '') === UPLOAD_TOKEN; }


// The signing certificates a head hands over (see #844): author/distributor key+cert as PEM (not
// a .p12: Node has no PKCS#12 parser), every profile the head holds since #44 (certs.js has the
// shape). Kept in memory and persisted best-effort.
function loadCerts() {
    if (CERTS) return CERTS;
    for (var i = 0; i < CERT_DIRS.length; i++) {
        var f = path.join(CERT_DIRS[i], CERT_NAME), raw;
        try { raw = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { continue; }
        var store = certs.fromStored(raw);
        if (!store) continue;
        CERTS = store; CERT_FILE = f;
        // Found in a worse place (0.3.3 kept it in $HOME or /tmp), or in the one-profile shape: write it back.
        if (i > 0 || !Array.isArray(raw.certificates)) saveCerts(CERTS);
        return CERTS;
    }
    return null;
}
// Which profile each package was last signed with here, so an update takes the same one first.
var CERT_BY_PKG = null, CERT_BY_PKG_NAME = '.a2s-tvstore-cert-by-package.json';
function certByPackage() {
    if (CERT_BY_PKG) return CERT_BY_PKG;
    try { CERT_BY_PKG = JSON.parse(fs.readFileSync(path.join(DATA_DIR, CERT_BY_PKG_NAME), 'utf8')) || {}; } catch (e) { CERT_BY_PKG = {}; }
    return CERT_BY_PKG;
}
// Package id -> { name, level } of the profile it was last signed with here, for the page's "Sign
// with" line: the service signs an app it installed before with that profile first, whatever the
// manifest asks (#50), so the page should say the same.
function rememberedLevels() {
    var map = certByPackage(), store = loadCerts(), out = {};
    var byId = {};
    ((store && store.certificates) || []).forEach(function (c) { byId[c.id] = c; });
    for (var pkg in map) if (map.hasOwnProperty(pkg) && byId[map[pkg]]) out[pkg] = { name: byId[map[pkg]].name, level: byId[map[pkg]].level };
    return out;
}
function rememberCert(packageId, certId) {
    if (!packageId || !certId || !DATA_DIR) return;
    var map = certByPackage(); if (map[packageId] === certId) return;
    map[packageId] = certId;
    try { fs.writeFileSync(path.join(DATA_DIR, CERT_BY_PKG_NAME), JSON.stringify(map)); } catch (e) {}
}
// A removed profile is no longer the one any package took first.
function forgetCert(certId) {
    var map = certByPackage(), changed = false;
    for (var pkg in map) if (map.hasOwnProperty(pkg) && map[pkg] === certId) { delete map[pkg]; changed = true; }
    if (changed && DATA_DIR) { try { fs.writeFileSync(path.join(DATA_DIR, CERT_BY_PKG_NAME), JSON.stringify(map)); } catch (e) {} }
}
function certById(store, id) { return ((store && store.certificates) || []).filter(function (c) { return !!id && c.id === id; })[0] || null; }
function saveCerts(b) {
    CERTS = b; CERT_ERROR = null;
    for (var i = 0; i < CERT_DIRS.length; i++) {
        var f = path.join(CERT_DIRS[i], CERT_NAME);
        // Written beside the file and moved over it: a service stopped in the middle of the write
        // (the TV does that, and so does a test) used to leave an empty file, and with it a TV
        // that had lost its certificate.
        try { fs.writeFileSync(f + '.new', JSON.stringify(b)); fs.renameSync(f + '.new', f); CERT_FILE = f; log('cert: stored in ' + f); return; }
        catch (e) { CERT_ERROR = f + ': ' + e.message; log('cert: cannot write ' + CERT_ERROR); }
    }
}
function haveCerts() { var c = loadCerts(); return !!(c && c.certificates && c.certificates.length); }
function certLabel(c) { return '\u2018' + (c.name || c.id.slice(0, 12)) + '\u2019' + (c.level === 'partner' ? ' (Partner)' : c.level === 'public' ? ' (Public)' : ''); }
function levelName(l) { return l === 'partner' ? 'Partner' : 'Public'; }

// The apps on this TV and their removal (#142), both over the TV's developer connection: sdbd
// lists what is installed (0 vd_applist), with the TV's own word on whether an app can be removed,
// and removes one (0 vd_appuninstall). Only an app the listing names is removed, by the id the
// listing gives it, and the listing read again afterwards is what says whether it went: the words
// of the answer differ from set to set. An app the TV lists as its own (is_removable 0) is tried
// like any other when the person at the TV asks for it; the TV has the last word.
function shortReply(out) { return String(out || '').replace(/\s+/g, ' ').trim().slice(0, 200); }
// A TV that does not finish its answer is given up on after LIST_WAIT (#126). Without that the
// request never ended and its connection stayed open: every later one was then told that an
// install was running, until TV-Store was started again, and sdbd (one client at a time) was held.
// A2S_LIST_WAIT (ms) shortens the first for the tests.
var LIST_WAIT = parseInt(process.env.A2S_LIST_WAIT, 10) > 0 ? parseInt(process.env.A2S_LIST_WAIT, 10) : 20000, UNINSTALL_WAIT = 60000, DUID_WAIT = 10000;
function readTvApps(c, cb) {
    c.shell('0 vd_applist', function (err, out) {
        if (err && err.code === 'SDB_TIMEOUT') return cb(coded('NO_LISTING', 'The TV did not answer when asked for its apps (waited ' + Math.round(LIST_WAIT / 1000) + ' s). Try again; if it keeps happening, restart the TV.'));
        if (err) return cb(err);
        if (!tvapps.isListing(out)) return cb(coded('NO_LISTING', 'The TV did not list its apps' + (shortReply(out) ? ' (it answered: ' + shortReply(out) + ')' : '') + '.'));
        cb(null, tvapps.parse(out));
    }, LIST_WAIT);
}
// sdbd takes one connection at a time: while TV-Store installs, a second one is dropped the way a
// wrong Host PC IP is, and the advice for that would be wrong.
function sdbBusy() { return SDB_ACTIVE > 0 ? coded('BUSY', 'TV-Store is using the TV\u2019s developer connection right now (it is installing, removing or listing apps). Try again when it is done.') : null; }
function listTvApps(cb) {
    if (iplugCan('list')) return iplugDo('list', null, function (err, apps) {
        if (err && err.transport) { log('tvapps: ' + err.message + '; asking the TV itself'); return listTvAppsUsual(cb); }
        cb(err, apps);
    });
    listTvAppsUsual(cb);
}
function listTvAppsUsual(cb) {
    var busy = sdbBusy();
    if (busy) return cb(busy);
    connectSdb(sdbHosts(), function (err, c) {
        if (err) return cb(err);
        readTvApps(c, function (err, apps) { c.end(); cb(err, apps); });
    });
}
function uninstall(b, cb) {
    var want = String((b && b.id) || '');
    if (!tvapps.SAFE_ID.test(want)) return cb(coded('BAD_ID', 'need { id } with the app\u2019s id on this TV'));
    var own = coded('SELF', 'TV-Store cannot remove itself. Remove it from the TV\u2019s own Apps menu (Apps, Settings, Delete).');
    if (tvapps.belongs(want, OWN_PKG)) return cb(own);
    // An installer on this TV that removes apps (#215). With its own list the app is looked up
    // there, for the package id and the name; without one the id asked for is all there is.
    if (iplugCan('uninstall')) {
        var ip = IPLUG.info, usual = function (why) { log('uninstall: ' + why + '; asking the TV itself'); uninstallUsual(b, want, own, cb); };
        var go = function (app) {
            var pkg = (app && app.pkgid) || tvapps.packageOf(app ? app.id : want), name = (app && app.title) || want;
            if (tvapps.belongs(pkg, OWN_PKG) || (app && tvapps.belongs(app.id, OWN_PKG))) return cb(own);
            log('uninstall: removing ' + name + ' (' + pkg + ') through ' + ip.name);
            iplugDo('uninstall', { packageId: pkg, appId: app ? app.id : want, name: name }, function (err, r) {
                if (err && err.transport) return usual(err.message);
                if (err) return cb(err);
                forgetSource(pkg);
                log('uninstall: ' + name + ' is off this TV, by ' + ip.name + (r.already ? ' (it was gone already)' : ''));
                cb(null, { id: app ? app.id : want, title: app ? app.title : '', gone: true, freed: app ? app.size : 0, already: r.already });
            });
        };
        if (!iplugCan('list')) return go(null);
        return iplugDo('list', null, function (err, apps) {
            if (err && err.transport) return usual(err.message);
            if (err) return cb(err);
            var app = tvapps.find(apps, want);
            if (!app) { log('uninstall: ' + want + ' is not on this TV, by ' + ip.name + '\'s list'); return cb(null, { id: want, gone: true, already: true }); }
            go(app);
        });
    }
    uninstallUsual(b, want, own, cb);
}
function uninstallUsual(b, want, own, cb) {
    var busy = sdbBusy();
    if (busy) return cb(busy);
    connectSdb(sdbHosts(), function (err, c) {
        if (err) return cb(err);
        readTvApps(c, function (err, apps) {
            if (err) { c.end(); return cb(err); }
            var app = tvapps.find(apps, want);
            if (!app) {
                // Not in the TV's list. Its package manager may still have it: an app like that opens
                // by id and takes room, and "is not on this TV" would be wrong.
                var appId = tvapps.SAFE_ID.test(String((b && b.appId) || '')) ? String(b.appId) : want;
                var pm = platformApp(appId);
                if (!pm.known || !pm.has) {
                    c.end();
                    log('uninstall: ' + want + ' is not in the TV\'s list' + (pm.known ? ', and its package manager does not have ' + appId + ' either' : '; its package manager could not be asked (' + (pm.why || 'no answer') + ')'));
                    return cb(null, { id: want, gone: true, already: true });
                }
                if (tvapps.belongs(appId, OWN_PKG)) { c.end(); return cb(own); }
                if (tvOwnId(appId) || tvOwnId(want)) { c.end(); return cb(coded('TV_OWN_APP', appId + ' belongs to the TV. TV-Store does not remove it.')); }
                var ids = [appId, want, tvapps.packageOf(appId)].filter(function (x, i, all) { return tvapps.SAFE_ID.test(x) && all.indexOf(x) === i; });
                log('uninstall: ' + appId + ' is not in the TV\'s list, but its package manager has it (' + (pm.place || 'no place given') + '); asking the TV to remove ' + ids.join(', then '));
                // What the page is told once the TV has been asked every way there is.
                var told = function (r) {
                    var viaPm = r.pmAsked && r.pmAsked.length;
                    if (r.gone === true) {
                        forgetSource(tvapps.packageOf(appId));
                        pkgs.forEach(forgetSource);
                        log('uninstall: ' + appId + ' is off this TV: its package manager no longer has it (asked for ' + r.asked.join(', ') + (viaPm ? '; then the package manager itself for ' + r.pmAsked.join(', ') : '') + (r.pm2Asked ? '; then sdbd\'s app command service' : '') + ')');
                        return cb(null, { id: want, gone: true, unlisted: true });
                    }
                    var why = r.gone === false ? tvapps.keptWhy(r.said) : '';
                    var logged = tvLogAbout(appId);
                    if (logged) log('uninstall: ' + logged);
                    log('uninstall: ' + appId + (r.gone === false ? ' is still on this TV, by its package manager' + (viaPm ? ', also after the package manager itself was asked' : '') + (why ? '; ' + why : '') : ': the package manager could not be asked again'));
                    var pmTold = viaPm ? ' The package manager itself was asked too' + (r.pmSaid ? ' and answered: ' + shortReply(r.pmSaid) : ', and gave no answer') + '.' : '';
                    cb(coded('UNINSTALL_FAILED', r.gone === false
                        ? 'The TV did not remove ' + appId + '. Its own app list does not have this app, though the app is installed' + (r.said ? '. It answered: ' + shortReply(r.said) : ', and it gave no reason') + '.' + pmTold + (why ? ' ' + why : '')
                        : 'The TV was asked to remove ' + appId + (r.said ? ' and answered: ' + shortReply(r.said) : '') + '.' + pmTold + ' Whether it is gone could not be read back.'));
                };
                // When the app service has no record of the app (132) its uninstall can do nothing:
                // the package manager is then asked itself, by package id (tvapps.removeUnlistedBoth).
                var pkgs = tvapps.packageIds(appId, pm.pkg, pm.place).filter(function (p) { return !tvapps.belongs(p, OWN_PKG) && !tvOwnId(p); });
                return tvapps.removeUnlistedBoth(ids, pkgs, function (id, done) {
                    c.shell('0 vd_appuninstall ' + id, function (err, out) {
                        log('uninstall: vd_appuninstall ' + id + ' reply: ' + (err ? err.message : tvapps.verdict(out).text.slice(0, 200) || 'nothing'));
                        done(err, out);
                    }, UNINSTALL_WAIT);
                }, function (pkg, done) {
                    log('uninstall: the TV\'s app service has no record of ' + appId + ' (132); asking its package manager itself to remove the package ' + pkg + ' (0 appuninstall)');
                    c.shell('0 appuninstall ' + pkg, function (err, out) {
                        log('uninstall: appuninstall ' + pkg + ' reply: ' + (err ? err.message : String(out || '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'nothing'));
                        done(err, out);
                    }, UNINSTALL_WAIT);
                }, function () { var p = platformApp(appId); return p.known ? p.has : null; }, function (r) {
                    c.end();
                    told(r);
                }, undefined, function (pkg, done) {
                    log('uninstall: ' + appId + ' is still there; asking sdbd\'s own app command service to remove the package ' + pkg + ' (appcmd:uninstall)');
                    c.appcmd('uninstall:' + pkg, function (err, out) {
                        log('uninstall: appcmd:uninstall:' + pkg + ' reply: ' + (err ? err.message : String(out || '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'nothing'));
                        done(err, out);
                    }, UNINSTALL_WAIT);
                });
            }
            if (tvapps.belongs(app.id, OWN_PKG)) { c.end(); return cb(own); }
            var name = app.title || app.id;
            log('uninstall: removing ' + name + ' (' + app.id + ')' + (app.removable ? '' : ', which the TV lists as one of its own (is_removable 0)'));
            c.shell('0 vd_appuninstall ' + app.id, function (err, out) {
                var v = tvapps.verdict(err ? '' : out);
                log('uninstall: vd_appuninstall reply: ' + (err ? err.message : v.text.slice(0, 200)));
                readTvApps(c, function (lerr, after) {
                    c.end();
                    var still = lerr ? null : !!tvapps.find(after, app.id);
                    if (still === false || (still === null && !err && v.ok)) {
                        forgetSource(tvapps.packageOf(app.id));
                        log('uninstall: ' + name + ' is off this TV' + (still === null ? ' by the TV\u2019s answer (the list could not be read again: ' + lerr.message + ')' : ''));
                        return cb(null, { id: app.id, title: app.title, gone: true, freed: app.size });
                    }
                    var said = err ? err.message : v.text;
                    log('uninstall: ' + name + ' is still on this TV');
                    if (!app.removable) return cb(coded('TV_OWN_APP', 'The TV did not remove ' + name + '. It lists the app as one of its own, and those it keeps' + (said ? ' (it answered: ' + shortReply(said) + ')' : '') + '.'));
                    cb(coded('UNINSTALL_FAILED', 'The TV did not remove ' + name + (said ? '. It answered: ' + shortReply(said) : ', and gave no reason') + '.'));
                });
            }, UNINSTALL_WAIT);
        });
    });
}

// ---- TV-Store's own state as a backup (#146); backup.js has the format and the why -----------------
// Out: the TV-Store screen asks for it with the page token (POST /backup/make, for Apps2Samsung, which
// drives the screen), or it has the service show a code (POST /backup/offer) that a browser on the
// LAN sends back to get the file (POST /backup/download): once, within ten minutes, five wrong
// tries and the code is void. The file holds the signing keys, so no address gets it without the
// person at the TV. In: a browser sends a file (POST /backup/restore), or the screen hands one over
// (POST /backup/take); it waits, checked and rebuilt, until the screen applies it with the token
// (POST /backup/apply) or drops it (POST /backup/discard).
// Without anybody at the TV (#149): GET /backup/public gives a device on the LAN the backup without
// its secrets, for the copy Apps2Samsung keeps of a TV by itself. The screen's part of it lives in
// the screen's storage, so the screen hands it over when it starts and when it changes
// (POST /backup/page, with the token) and the service keeps the last one on disk.
var BACKUP_OFFER = null;       // { page, app, code, until, wrong, taken: { from, at } | null }
var BACKUP_CODE_MS = 10 * 60 * 1000, BACKUP_WRONG_MAX = 5;
var RESTORE = null;            // { id, from, at, backup }: the backup waiting for a yes on the TV
function backupParts(page, app) {
    return { page: page, tvStore: app && app.version, tv: app && app.device, duid: DUID,
             certificates: loadCerts(), certByPackage: certByPackage(), sources: SOURCES, sourceOf: sourceOfPackage(), renames: renames(), userSettings: usetAll(),
             // A relay that turned itself on is no choice to carry over: the next TV decides again.
             relay: RELAY_CFG.chosen ? { enabled: RELAY_CFG.enabled, port: RELAY_CFG.port, allow: RELAY_CFG.allow, chosen: true } : null,
             browser: { enabled: BROWSER_CFG.enabled },
             plugins: PLUGIN_STATE.added.length || Object.keys(PLUGIN_STATE.off).length ? { added: PLUGIN_STATE.added, off: PLUGIN_STATE.off } : null };
}
var PAGE_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-page.json') : null;
var PUBLIC_MARK_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-backup-public.json') : null;
var PAGE_KEPT = null;          // { page, app: { version, device }, at }: what the screen last handed over
var PUBLIC_MARK = null;        // { hash, madeAt }: the public backup as it was last made, and since when
function metaPart(a) { return { version: a && typeof a.version === 'string' ? a.version.slice(0, 20) : '', device: a && typeof a.device === 'string' ? a.device.slice(0, 80) : '' }; }
try {
    if (PAGE_FILE && fs.existsSync(PAGE_FILE)) {
        var pk = JSON.parse(fs.readFileSync(PAGE_FILE, 'utf8'));
        if (pk && typeof pk === 'object' && pk.page && typeof pk.page === 'object') PAGE_KEPT = { page: backup.pagePart(pk.page), app: metaPart(pk.app), at: typeof pk.at === 'string' ? pk.at : '' };
    }
} catch (e) { log('backup: cannot read ' + PAGE_FILE + ': ' + e.message); }
try {
    if (PUBLIC_MARK_FILE && fs.existsSync(PUBLIC_MARK_FILE)) {
        var pm = JSON.parse(fs.readFileSync(PUBLIC_MARK_FILE, 'utf8'));
        if (pm && typeof pm.hash === 'string' && typeof pm.madeAt === 'string' && !isNaN(new Date(pm.madeAt).getTime())) PUBLIC_MARK = { hash: pm.hash, madeAt: pm.madeAt };
    }
} catch (e) { log('backup: cannot read ' + PUBLIC_MARK_FILE + ': ' + e.message); }
// POST /backup/page { token, page, app } from the screen: kept when it differs from the last one.
function keepPage(b) {
    var page = backup.pagePart(b.page), app = metaPart(b.app);
    if (PAGE_KEPT && JSON.stringify([PAGE_KEPT.page, PAGE_KEPT.app]) === JSON.stringify([page, app])) return { ok: true, changed: false };
    PAGE_KEPT = { page: page, app: app, at: new Date().toISOString() };
    if (PAGE_FILE) { try { fs.writeFileSync(PAGE_FILE, JSON.stringify(PAGE_KEPT)); } catch (e) { log('backup: cannot save the screen\u2019s part: ' + e.message); } }
    logv('backup: the screen handed over its part (' + (page.pins || []).length + ' pinned)');
    backupPublic();            // so that madeAt is this moment, not the next time somebody asks
    return { ok: true, changed: true };
}
// The backup GET /backup/public gives, or null while the screen has handed nothing over. madeAt is
// the moment its content last changed: it is compared with the one before on every call, since what
// the service keeps changes in many places.
function backupPublic() {
    if (!PAGE_KEPT) return null;
    var made = backup.make(backupParts(PAGE_KEPT.page, PAGE_KEPT.app), { secrets: false, shortenUrls: true }), hash = backup.contentHash(made);
    if (!PUBLIC_MARK || PUBLIC_MARK.hash !== hash) {
        PUBLIC_MARK = { hash: hash, madeAt: made.madeAt };
        if (PUBLIC_MARK_FILE) { try { fs.writeFileSync(PUBLIC_MARK_FILE, JSON.stringify(PUBLIC_MARK)); } catch (e) { log('backup: cannot save the mark of the backup without keys: ' + e.message); } }
    }
    made.madeAt = PUBLIC_MARK.madeAt;
    return made;
}
function backupLine(b) {
    var s = backup.summary(b);
    return s.pins + ' pinned, ' + s.sources.length + ' source(s), ' + (s.secrets ? s.certificates.length + ' signing certificate(s), settings of ' + s.userSettings + ' app(s)' : 'no certificates and no app settings');
}
function offerLive() { if (BACKUP_OFFER && Date.now() > BACKUP_OFFER.until) BACKUP_OFFER = null; return BACKUP_OFFER; }
function publicOffer() { var o = offerLive(); return o ? { until: new Date(o.until).toISOString(), open: !!o.code, taken: o.taken } : null; }
function backupOffer(b) {
    if (b.close) { BACKUP_OFFER = null; return { ok: true }; }
    var code = ('00000' + (crypto.randomBytes(4).readUInt32BE(0) % 1000000)).slice(-6), ip = ownIp();
    BACKUP_OFFER = { page: b.page, app: b.app, code: code, until: Date.now() + BACKUP_CODE_MS, wrong: 0, taken: null };
    log('backup: the TV shows a code for one download of the backup, good for ' + Math.round(BACKUP_CODE_MS / 60000) + ' minutes');
    return { ok: true, code: code, until: new Date(BACKUP_OFFER.until).toISOString(), url: ip ? 'http://' + ip + ':' + PORT + '/backup' : null };
}
// POST /backup/download { code, secrets } from a browser: cb(code, answer), the answer being the backup.
function backupDownload(b, from, cb) {
    var o = offerLive();
    if (!o || !o.code) return cb(403, { ok: false, error: 'There is no code on the TV right now. Open TV-Store\u2019s Settings on the TV and press Back up or restore.' });
    if (String((b && b.code) || '') !== o.code) {
        var out = ++o.wrong >= BACKUP_WRONG_MAX;
        if (out) BACKUP_OFFER = null;
        log('backup: wrong code from ' + from + (out ? '; that was try ' + BACKUP_WRONG_MAX + ', so the code is void' : ''));
        return cb(403, { ok: false, error: 'That is not the code the TV shows.' + (out ? ' Too many wrong tries: ask for a new code on the TV.' : '') });
    }
    var made = backup.make(backupParts(o.page, o.app), { secrets: b.secrets !== false });
    o.code = null; o.page = null; o.taken = { from: from, at: new Date().toISOString() };
    log('backup: downloaded by ' + from + ': ' + backupLine(made));
    cb(200, made);
}
// A request body as text, up to max bytes.
function bodyText(req, max, cb) {
    var c = [], n = 0, done = false;
    function fin(err, t) { if (done) return; done = true; cb(err, t); }
    req.on('data', function (d) { if (done) return; n += d.length; if (n > max) { req.resume(); return fin(coded('TOO_BIG', 'that file is too big to be a TV-Store backup')); } c.push(d); });
    req.on('end', function () { fin(null, Buffer.concat(c).toString('utf8')); });
    req.on('error', function (e) { fin(e); });
}
function publicRestore() {
    if (!RESTORE) return null;
    var s = backup.summary(RESTORE.backup);
    return { id: RESTORE.id, from: RESTORE.from, at: RESTORE.at, summary: s, otherTv: !!(s.duid && DUID && s.duid !== DUID) };
}
// A backup that came in, as text or as the object: checked, then kept for the screen. { ok, restore } or { ok: false, error }.
function restoreTake(input, from) {
    var r = backup.parse(input);
    if (r.error) { log('restore: refused a file from ' + from + ': ' + r.error); return { ok: false, error: r.error }; }
    RESTORE = { id: crypto.randomBytes(8).toString('hex'), from: from, at: new Date().toISOString(), backup: r.backup };
    log('restore: a backup' + (r.backup.madeAt ? ' made ' + r.backup.madeAt : '') + (r.backup.tv ? ' on ' + r.backup.tv : '') + ' from ' + from + ' waits for OK on the TV: ' + backupLine(r.backup));
    return { ok: true, restore: publicRestore() };
}
// POST /backup/apply { token, id, installed: [package ids on the TV] } from the screen. What the
// TV holds stays: certificates and sources are added to those here, a record about a package only
// where the TV has that package and no record yet. The apps' settings and the switches are the
// backup's. cb(err, { page, applied }): page is the screen's part, to put into its own storage.
function restoreApply(b, cb) {
    if (!RESTORE || b.id !== RESTORE.id) return cb(coded('NO_RESTORE', 'that backup is no longer waiting on the TV; send it again'));
    var bk = RESTORE.backup, s = bk.service, here = backup.forInstalled(bk, b.installed), applied = { certificates: 0, sources: 0, userSettings: 0 }, k;
    RESTORE = null;
    if (s.certificates) {
        var had = haveCerts() ? loadCerts().certificates.length : 0, store = backup.mergeCertificates(loadCerts(), s.certificates);
        applied.certificates = store.certificates.length - had;
        if (applied.certificates > 0 || !had) saveCerts(store);
    }
    if (DATA_DIR) {
        var byPkg = certByPackage(), held = loadCerts(), changed = false;
        for (k in s.certByPackage) if (s.certByPackage.hasOwnProperty(k) && !byPkg.hasOwnProperty(k) && certById(held, s.certByPackage[k])) { byPkg[k] = s.certByPackage[k]; changed = true; }
        if (changed) { try { fs.writeFileSync(path.join(DATA_DIR, CERT_BY_PKG_NAME), JSON.stringify(byPkg)); } catch (e) { log('restore: cannot save which certificate each package took: ' + e.message); } }
    }
    s.sources.forEach(function (src) { if (sourceById(src.repositoryId)) return; SOURCES.push(src); applied.sources++; });
    // A source whose address the backup cut short (#149) is not added as half an address: the screen names it.
    applied.sourcesReenter = (s.sourcesReenter || []).filter(function (src) { return !sourceById(src.repositoryId); }).map(function (src) { return { name: src.name, domain: src.domain }; });
    if (applied.sourcesReenter.length) log('restore: not added, to enter again under Sources (the backup left out the key in the address): ' + applied.sourcesReenter.map(function (x) { return x.name + ' (' + x.domain + ')'; }).join(', '));
    if (applied.sources) saveSources();
    var of = sourceOfPackage(), ofChanged = false;
    for (k in here.sourceOf) if (here.sourceOf.hasOwnProperty(k) && !of.hasOwnProperty(k) && (here.sourceOf[k] === 'official' || sourceById(here.sourceOf[k]))) { of[k] = here.sourceOf[k]; ofChanged = true; }
    if (ofChanged) saveSourceOf();
    var ren = renames(), renAdded = here.renames.filter(function (r) { return !ren.some(function (x) { return x.newPackageId === r.newPackageId; }); });
    if (renAdded.length) {
        RENAMES = ren.concat(renAdded);
        if (DATA_DIR) { try { fs.writeFileSync(path.join(DATA_DIR, RENAMES_NAME), JSON.stringify(RENAMES)); } catch (e) { log('restore: cannot save the package id renames: ' + e.message); } }
    }
    var uset = usetAll();
    for (k in s.userSettings) if (s.userSettings.hasOwnProperty(k)) { uset[k] = s.userSettings[k]; applied.userSettings++; }
    if (applied.userSettings && USET_FILE) { try { fs.writeFileSync(USET_FILE, JSON.stringify(uset), { mode: 384 }); } catch (e) { log('restore: cannot save the apps\u2019 settings: ' + e.message); } }
    if (s.browser && s.browser.enabled !== BROWSER_CFG.enabled) applyBrowserSettings(s.browser);
    // The plugins (#206): the added ones come back off (each is asked about again when it is turned
    // on), and the catalog's that were off are off again.
    applied.plugins = 0;
    if (s.plugins) {
        s.plugins.added.forEach(function (e) {
            if (PLUGIN_STATE.added.length >= PLUGIN_MAX_ADDED || PLUGIN_STATE.added.some(function (x) { return x.id === e.id; })) return;
            PLUGIN_STATE.added.push({ id: e.id, url: e.url }); applied.plugins++;
        });
        Object.keys(s.plugins.off).forEach(function (id) { PLUGIN_STATE.off[id] = true; });
        savePlugins();
        if (applied.plugins) log('restore: ' + applied.plugins + ' plugin(s) added by address are back, turned off: Settings, Plugins turns each on');
    }
    log('restore: put back on the TV: ' + applied.certificates + ' signing certificate(s) added, ' + applied.sources + ' source(s) added, settings of ' + applied.userSettings + ' app(s), and the screen\u2019s part (pinned apps and Settings)');
    function done() {
        cb(null, { applied: applied, page: { settings: bk.page.settings || null, pins: bk.page.pins || null, certChoice: bk.page.certChoice || null, movedSeen: bk.page.movedSeen || null, variants: here.variants, webVersions: here.webVersions, apps: here.apps } });
    }
    if (!s.relay) return done();
    var r = { enabled: s.relay.enabled, allow: s.relay.allow };
    if (s.relay.port && !relayPortProblem(s.relay.port)) r.port = s.relay.port;
    applyRelaySettings(r, done);
}

// ---- updates while TV-Store is closed (#157) -----------------------------------------------------------
// The screen updates apps by itself while it is open (#154). Started without it, the service does a
// round of its own: it waits AUTO_WAIT for the screen to turn up, and when nothing asked for
// anything it reads the catalog and the TV's list and installs the updates of the plan the screen
// last handed over (updater.js says what an update is), one app at a time. Only with the switch
// for it on. A round that cannot run (no network yet, the developer connection does not answer)
// is tried again twice, then left for the next start. Nothing is ever shown: the log says what
// happened, and the screen says it the next time it opens (`landed`).
// An app that runs is left alone. Where the TV does not say what runs, a round only goes shortly
// after the TV started (AUTO_BOOT), when nothing is on screen yet.
// The service does not end itself afterwards: on newer TVs the process may not be this service's
// alone, and how the screen gets a service back that let go of its port is not proven on a TV.
var AUTO_FILE = DATA_DIR ? path.join(DATA_DIR, '.a2s-auto.json') : null;
var AUTO = { plan: null, tried: {}, landed: [], last: '', boot: '' };
try {
    if (AUTO_FILE && fs.existsSync(AUTO_FILE)) {
        var au = JSON.parse(fs.readFileSync(AUTO_FILE, 'utf8'));
        if (au && typeof au === 'object') {
            if (au.plan) AUTO.plan = updater.plan(au.plan);
            if (au.tried && typeof au.tried === 'object' && !Array.isArray(au.tried)) AUTO.tried = au.tried;
            if (Array.isArray(au.landed)) AUTO.landed = au.landed.filter(function (l) { return l && typeof l.key === 'string'; }).slice(-50);
            if (typeof au.last === 'string') AUTO.last = au.last;
            if (typeof au.boot === 'string') AUTO.boot = au.boot;
        }
    }
} catch (e) { log('auto: cannot read ' + AUTO_FILE + ': ' + e.message); }
function envMs(name, dflt) { var n = parseInt(process.env[name], 10); return n >= 0 ? n : dflt; }
var AUTO_WAIT = envMs('A2S_AUTO_WAIT', 60000), AUTO_RETRY = envMs('A2S_AUTO_RETRY', 60000), AUTO_EVERY = envMs('A2S_AUTO_EVERY', 6 * 60 * 60 * 1000), AUTO_BOOT = envMs('A2S_AUTO_BOOT', 10 * 60 * 1000);
// Started by the TV or by the screen (#158): the TV starts the service right after it starts itself
// (on-boot in config.xml, where the firmware keeps it), the screen whenever TV-Store is opened. A
// start within BOOT_START of the TV's own, with nothing asking for anything during AUTO_WAIT, was
// the TV's. The last such time is kept (AUTO.boot) and given out on /ping: Settings shows it, and
// it is how a reporter tells whether their model keeps on-boot.
var BOOT_START = envMs('A2S_BOOT_START', 5 * 60 * 1000), START_UPTIME = os.uptime() * 1000;
function noteBootStart() {
    if (SEEN_REQUEST || START_UPTIME > BOOT_START) return;
    AUTO.boot = new Date().toISOString(); saveAuto();
    log('auto: the TV started this service by itself, ' + Math.round(START_UPTIME / 1000) + ' s after it started');
}
var AUTO_NOW = {};             // app key -> the version tried since this service started
var AUTO_RUN = null;           // { key, name } while a round installs
var AUTO_BUSY = false;         // a round is under way
var SEEN_REQUEST = 0;          // when something first asked this service for anything: the screen, or a browser
function saveAuto() { if (AUTO_FILE) { try { fs.writeFileSync(AUTO_FILE, JSON.stringify(AUTO)); } catch (e) { log('auto: cannot save ' + AUTO_FILE + ': ' + e.message); } } }
function autoPublic() { return { running: AUTO_RUN ? AUTO_RUN.name : null, landed: AUTO.landed, last: AUTO.last }; }
// POST /auto/plan { token, settings, tizen, tvApps, items } from the screen.
function autoPlan(b) {
    var p = updater.plan(b);
    if (AUTO.plan && JSON.stringify(AUTO.plan) === JSON.stringify(p)) return { ok: true, changed: false };
    AUTO.plan = p;
    // What is no longer in the plan need not be remembered.
    Object.keys(AUTO.tried).forEach(function (k) { if (!p.items.some(function (i) { return i.key === k; })) delete AUTO.tried[k]; });
    saveAuto();
    logv('auto: the screen handed over its plan, ' + p.items.length + ' apps, apps ' + (p.settings.apps ? 'on' : 'off') + ', TV-Store ' + (p.settings.self ? 'on' : 'off') + ', while closed ' + (p.settings.closed ? 'on' : 'off'));
    return { ok: true, changed: true };
}
// The application ids that run now, or null when this TV does not say. A2S_RUNNING stands in for
// the platform in a test ("none", or ids with commas between them).
function runningApps(cb) {
    if (typeof process.env.A2S_RUNNING === 'string') return cb(process.env.A2S_RUNNING === 'none' ? [] : process.env.A2S_RUNNING.split(',').filter(Boolean));
    var done = false, timer = null;
    function once(v) { if (done) return; done = true; clearTimeout(timer); cb(v); }
    try {
        var t = typeof tizen !== 'undefined' ? tizen : null;   // eslint-disable-line no-undef
        if (!t || !t.application || typeof t.application.getAppsContext !== 'function') return once(null);
        timer = setTimeout(function () { once(null); }, 5000);
        t.application.getAppsContext(function (list) {
            var ids = [];
            for (var i = 0; list && i < list.length; i++) if (list[i] && list[i].appId) ids.push(String(list[i].appId));
            once(ids);
        }, function () { once(null); });
    } catch (e) { once(null); }
}
function autoRound(tryNo) {
    tryNo = tryNo || 1;
    var p = AUTO.plan;
    if (AUTO_BUSY || SEEN_REQUEST || HANDED_OVER) return;
    if (!p || !p.settings.closed || !(p.settings.apps || p.settings.self)) return logv('auto: updating while TV-Store is closed is off');
    if (AUTO.last && Date.now() - Date.parse(AUTO.last) < AUTO_EVERY) return logv('auto: looked for updates at ' + AUTO.last + '; not again yet');
    if (iplugOn() && IPLUG.info.prompts) return log('auto: TV-Store is closed, and ' + IPLUG.info.name + ' asks on the TV before every install; nothing is updated without somebody there');
    if (!haveCerts() && !iplugSigns()) return log('auto: TV-Store is closed and there is no signing certificate on this TV; nothing is updated');
    AUTO_BUSY = true;
    function end(line) { AUTO_BUSY = false; AUTO_RUN = null; log('auto: ' + line); }
    function again(why) {
        if (tryNo >= 3 || SEEN_REQUEST) return end(why + '; left for the next start');
        end(why + '; trying again in ' + Math.round(AUTO_RETRY / 1000) + ' s');
        setTimeout(function () { autoRound(tryNo + 1); }, AUTO_RETRY);
    }
    log('auto: TV-Store is closed; looking for updates of the ' + p.items.length + ' apps in its plan');
    withCatalog(function (err, cat) {
        if (err) return again('the catalog did not load (' + err.message + ')');
        withSources(true, function (list) {
            var all = updater.builds(cat.catalog);
            list.forEach(function (r) {
                if (r.verified) all = all.concat(updater.builds(r.verified.manifest, r.source.repositoryId));
                else log('auto: ' + sourceLabel(r.source.repositoryId) + ' did not load; its apps wait');
            });
            listTvApps(function (err, tvApps) {
                if (err) return again('the TV did not list its apps (' + err.message + ')');
                runningApps(function (running) {
                    var up = Math.round(os.uptime());
                    if (!running && up * 1000 > AUTO_BOOT) return end('this TV does not say which apps run, and it has been on for ' + Math.round(up / 60) + ' min; nothing is installed over an app that may be on screen');
                    var d = updater.due(p, all, tvApps, AUTO.tried, AUTO_NOW, running, function (file) { return !!usetGet(file); });
                    d.skipped.forEach(function (s) { log('auto: ' + s.item.name + ' waits: ' + s.why); });
                    AUTO.last = new Date().toISOString(); saveAuto();
                    var n = 0, failed = 0;
                    (function step() {
                        if (SEEN_REQUEST && d.list.length) return end('TV-Store was opened; its screen takes over with ' + d.list.length + ' still to do');
                        var c = d.list.shift();
                        if (!c) return end(n + failed === 0 ? 'nothing to update' : n + ' updated, ' + failed + ' failed');
                        var item = c.item, b = c.build;
                        // An app under an id of its own (#84) needs the TV's names to land on that copy again.
                        if (b.packageId && b.packageId !== item.packageId && !p.tvApps) { log('auto: ' + item.name + ' waits: it has an id of its own on this TV and the plan does not say what else is on it'); return step(); }
                        updater.mark(AUTO.tried, item.key, c.version, item.self ? updater.TRIES : 1);
                        AUTO_NOW[item.key] = c.version; saveAuto();
                        AUTO_RUN = { key: item.key, name: item.name };
                        var entry = { url: b.url, file: b.file, appId: item.appId, packageId: item.packageId, name: item.name, tizen: p.tizen, installed: true, replace: false, source: item.source };
                        if (p.tvApps) entry.tvApps = p.tvApps;
                        if (item.certLevel) entry.certLevel = item.certLevel;
                        if (item.self) { entry.selfUpdate = true; entry.fromVersion = item.have; entry.toVersion = b.version; }
                        // For what a head said is under this package id (toldAfterInstall).
                        entry.version = c.version;
                        log('auto: updating ' + item.name + ' from v' + item.have + ' to v' + c.version);
                        install(entry, function (err, r) {
                            AUTO_RUN = null;
                            if (err) { failed++; log('auto: the update of ' + item.name + ' failed' + (err.code ? ' [' + err.code + ']' : '') + ': ' + err.message); }
                            else {
                                n++; item.have = c.version;
                                AUTO.tried[item.key] = { v: c.version, n: updater.TRIES };
                                AUTO.landed = AUTO.landed.concat([{ key: item.key, name: item.name, file: b.file, packageId: (r && r.packageId) || item.packageId, version: c.version, web: item.web ? c.version : '', at: new Date().toISOString() }]).slice(-50);
                                log('auto: ' + item.name + ' is now v' + c.version);
                            }
                            saveAuto();
                            setTimeout(step, 1000);
                        });
                    })();
                });
            });
        });
    }, true);
}

var SERVER = http.createServer(function (req, res) {
    if (req.method === 'OPTIONS') { cors(res, 204, 'text/plain'); return res.end(); }
    if (!SEEN_REQUEST) SEEN_REQUEST = Date.now();
    noteReached(req);
    var route = url.parse(req.url).pathname;
    // The page polls /ping and /logs all the time; those would drown the rest.
    if (VERBOSE && !/^\/(ping|logs|log\.txt|uploads|icon\/.*|store\/state)$/.test(route)) res.on('finish', function () { logv('http: ' + req.method + ' ' + route + ' -> ' + res.statusCode); });
    if (route === '/log.txt') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' }); return res.end(logText()); }
    // The upload page and the upload itself come from a phone or PC (#30); the install of it only
    // from the TV-Store screen, below the gate and with the token.
    if (route === '/upload' && req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(uploadPage()); }
    if (route === '/upload' && (req.method === 'PUT' || req.method === 'POST')) return receiveUpload(req, res);
    // How that file fared, for whoever sent it (Apps2Samsung#1275).
    if (route === '/upload/result' && req.method === 'GET') {
        var wantId = String(url.parse(req.url, true).query.id || '');
        if (!UPLOAD_RESULT || UPLOAD_RESULT.id !== wantId) return json(res, 404, { ok: false, error: 'TV-Store knows no such file any more' });
        return json(res, 200, { ok: true, result: UPLOAD_RESULT });
    }
    // What a head says is under a package id on this TV (Apps2Samsung#1301). The head is a phone or
    // PC, so this is above the gate: 0.3.68 had it below, and every head got "only this TV may use
    // TV-Store". Like the store in a browser: by the TV's address, from a device that may connect,
    // and not from a page of another web site (a head sends no Origin).
    if (route === '/told' && req.method === 'POST') {
        var teller = relayMod.peerIp(req.socket) || 'a head';
        if (!lanHost(req) || !sameOrigin(req)) { req.resume(); log('told: refused a request from another web site (' + (req.headers.origin || req.headers.host) + ') via ' + teller); return storeJson(res, 403, { ok: false, error: 'only Apps2Samsung may say that' }); }
        if (!browserAllowed(req)) { req.resume(); log('told: refused ' + teller + ', it is not one of the devices picked under "Devices that may connect"'); return storeJson(res, 403, { ok: false, code: 'NOT_ALLOWED', error: teller + ' is not one of the devices picked under "Devices that may connect" in TV-Store\'s Settings on the TV' }); }
        return bodyText(req, 65536, function (err, text) {
            var b = null;
            if (!err) { try { b = JSON.parse(text || '{}'); } catch (e) {} }
            var took = b ? takeTold(b, teller) : null;
            if (!took) return storeJson(res, err && err.code === 'TOO_BIG' ? 413 : 400, { ok: false, error: 'need { apps: [{ packageId, catalogKey, version }] }' });
            storeJson(res, 200, { ok: true, changed: took.changed, count: took.count });
        });
    }
    // The relay's state is for the phone or PC that could not get through it (#58).
    // backupPublic says that GET /backup/public exists (#149): /ping is not for the LAN.
    if (route === '/relay' && req.method === 'GET') { probeOnAsk(); return json(res, 200, { ok: true, relay: relayPublic(), backupPublic: true }); }
    // The store in a browser (#101): the page, what the screen shows, and Install as a request to the
    // screen. Read and asked for from the LAN; never with CORS for other sites, never by a public name.
    var iconHex = /^\/icon\/([0-9a-fA-F]{64})$/.exec(route);
    var storeRoute = ((route === '/' || route === '/store') && req.method === 'GET') || (route === '/store/state' && req.method === 'GET') || (route === '/store/install' && req.method === 'POST');
    // The backup page (#146), its download (with the code the TV shows) and a file to restore; and
    // the backup without keys, which needs no code (#149).
    var backupRoute = ((route === '/backup' || route === '/backup/public') && req.method === 'GET') || ((route === '/backup/download' || route === '/backup/restore') && req.method === 'POST');
    if (storeRoute || backupRoute || (iconHex && req.method === 'GET' && !fromThisTv(req))) {
        var peer = relayMod.peerIp(req.socket);
        if (!lanHost(req)) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('open TV-Store by the TV\'s IP address'); }
        if (!browserAllowed(req)) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end(peer + ' is not one of the devices picked under "Devices that may connect" in TV-Store\'s Settings on the TV'); }
        if (backupRoute) {
            if (route === '/backup') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end(backup.page(ownIp())); }
            if (route === '/backup/public') {
                var pub = backupPublic();
                if (!pub) return storeJson(res, 409, { ok: false, code: 'NO_SCREEN_STATE', error: 'TV-Store has not been opened on the TV since it was installed, so there is no backup yet. Open TV-Store on the TV once.' });
                logv('backup: the one without keys read by ' + peer + ': ' + backupLine(pub));
                return storeJson(res, 200, pub);
            }
            if (!sameOrigin(req)) { req.resume(); log('backup: refused a request from another web site (' + req.headers.origin + ') via ' + peer); return storeJson(res, 403, { ok: false, error: 'only the backup page on this TV may do that' }); }
            if (route === '/backup/download') return body(req, function (err, b) {
                if (err || !b || typeof b !== 'object') return storeJson(res, 400, { ok: false, error: 'need { code }' });
                backupDownload(b, peer, function (code, out) { storeJson(res, code, out); });
            });
            return bodyText(req, backup.MAX_BYTES, function (err, text) {
                if (err) return storeJson(res, err.code === 'TOO_BIG' ? 413 : 400, { ok: false, error: err.message });
                var took = restoreTake(text, peer);
                storeJson(res, took.ok ? 200 : 400, took);
            });
        }
        if (iconHex && !storeRoute) {
            if (!BROWSER_CFG.enabled) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('installing from a browser is off'); }
            return icons.serve(iconHex[1].toLowerCase(), res);
        }
        if (route === '/store/state') return storeJson(res, 200, storePublic());
        if (route === '/store/install') {
            if (!sameOrigin(req)) { req.resume(); log('browser: refused a request from another web site (' + req.headers.origin + ') via ' + peer); return storeJson(res, 403, { ok: false, error: 'only the TV-Store page on this TV may ask for an install' }); }
            return body(req, function (err, b) {
                if (err || !b || typeof b !== 'object') return storeJson(res, 400, { ok: false, error: 'need { key } or { all: true }' });
                storeRequest(b, peer, function (code, out) { storeJson(res, code, out); });
            });
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(storePage.page(ownIp()));
    }
    // The rest only for this TV: the port is open to the LAN because Tizen 10 may not route a page's
    // request to the service over loopback, but nothing else on the network gets to hand over a
    // certificate or start an install.
    // The phone page for a plugin's address: typing an address with a remote is no fun. A phone
    // reaches it, so it stands above the gate. What is
    // sent only waits here: the screen asks the person at the TV, and only it can add.
    if (route === '/plugins/new' && req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(pluginPage()); }
    if (route === '/plugins/new' && req.method === 'POST') return body(req, function (err, b) {
        var u = !err && b ? plugins.httpsUrl(b.url) : '';
        if (!u) return json(res, 200, { ok: false, error: 'that is not an address that starts with https://' });
        if (PLUGIN_OFFERS.indexOf(u) < 0) { if (PLUGIN_OFFERS.length >= 5) PLUGIN_OFFERS.shift(); PLUGIN_OFFERS.push(u); }
        log('plugins: ' + u + ' sent from the phone page; waiting for the TV screen to ask');
        json(res, 200, { ok: true });
    });
    if (!fromThisTv(req)) { cors(res, 403, 'text/plain'); return res.end('only this TV may use TV-Store'); }
    if (route === '/ping' && !ENDED && replacedOnDisk() && !busy() && ownApp()) {
        // The screen sees RESTARTING and starts the service again once this one is gone.
        json(res, 503, { ok: false, code: 'RESTARTING', error: 'the service makes way for its new version' });
        return setTimeout(function () { handOver('service: TV-Store was updated'); exitSelf(); }, 100);
    }
    if (route === '/ping') probeOnAsk();
    if (route === '/ping') return iplugChecked(function () { json(res, 200, { ok: true, service: 'tv-store', ownIp: ownIp(), otherIps: ownAddress().others, logUrl: ownIp() ? 'http://' + ownIp() + ':' + PORT + '/log.txt' : null, signerReady: signer.ready, certReady: haveCerts(),
        certCount: haveCerts() ? loadCerts().certificates.length : 0, certNames: certs.names(loadCerts()), certificates: certs.summary(loadCerts()),
        certFile: CERT_FILE, certError: CERT_ERROR, duid: DUID || null, node: process.version, verbose: VERBOSE, relay: relayStatus(), installer: installerStatus(), usb: usbStatus(), remembered: rememberedLevels(), selfUpdate: SELF_UPDATE, bootStart: AUTO.boot,
        sources: SOURCES.map(publicSource), sourceOf: sourceOfPackage(), browser: browserStatus(), userSettings: usetKeys(), installerPlugin: iplugStatus() }); });
    // The page has shown how the last self-update went (#41); { version } is what runs now.
    if (route === '/handover' && req.method === 'POST') return body(req, function (err, b) { json(res, 200, takeHandOver(err ? null : b)); });
    if (route === '/selfupdate/ack' && req.method === 'POST') return body(req, function (err, b) {
        var running = !err && b && typeof b.version === 'string' ? b.version : '';
        if (SELF_UPDATE) log('self-update: the update to v' + (SELF_UPDATE.to || '?') + ' sent at ' + SELF_UPDATE.at + ' ' + ({ landed: 'landed', 'not-landed': 'did not land', unknown: 'has an unknown outcome' })[selfupdate.outcome(SELF_UPDATE, running)] + '; TV-Store v' + (running || '?') + ' runs now');
        clearSelfMark();
        json(res, 200, { ok: true });
    });
    if (route === '/log/page' && req.method === 'POST') return body(req, function (err, b) {
        if (err || !b || !Array.isArray(b.lines)) return json(res, 400, { ok: false, error: 'need { lines: [text] }' });
        json(res, 200, { ok: true, verbose: VERBOSE, logged: logPage(b.lines) });
    });
    // The address of the TV's active connection, from the TV-Store screen (tizen.systeminfo).
    if (route === '/address' && req.method === 'POST') return body(req, function (err, b) {
        if (err || !b || typeof b.ip !== 'string') return json(res, 400, { ok: false, error: 'need { ip }' });
        if (!fromThisTv(req)) return json(res, 403, { ok: false, error: 'only the TV-Store screen says which connection is active' });
        ADDR_SCREEN = ownaddr.clean(b.ip).slice(0, 40);
        var a = ownAddress();
        json(res, 200, { ok: true, ownIp: a.ip, otherIps: a.others, why: a.why });
    });
    if (route === '/settings' && req.method === 'POST') return body(req, function (err, b) {
        if (err || !b || (typeof b.verbose !== 'boolean' && b.relay === undefined && b.installer === undefined && b.browser === undefined && b.usb === undefined)) return json(res, 400, { ok: false, error: 'need { verbose: true|false }, { relay: { enabled, port, allow } }, { installer: { mode } }, { browser: { enabled } } and/or { usb: { enabled } }' });
        if (b.browser !== undefined && (!b.browser || typeof b.browser !== 'object' || typeof b.browser.enabled !== 'boolean')) return json(res, 400, { ok: false, error: 'browser must be { enabled: true|false }' });
        if (b.relay !== undefined) { var why = relaySettingsProblem(b.relay); if (why) return json(res, 400, { ok: false, error: why }); }
        if (b.installer !== undefined) { var iwhy = installerSettingsProblem(b.installer); if (iwhy) return json(res, 400, { ok: false, error: iwhy }); }
        if (b.usb !== undefined && (!b.usb || typeof b.usb !== 'object' || typeof b.usb.enabled !== 'boolean')) return json(res, 400, { ok: false, error: 'usb must be { enabled: true|false }' });
        if (typeof b.verbose === 'boolean') setVerbose(b.verbose);
        if (b.usb !== undefined) applyUsbSettings(b.usb);
        if (b.installer !== undefined) applyInstallerSettings(b.installer);
        if (b.browser !== undefined) applyBrowserSettings(b.browser);
        if (b.relay === undefined) return json(res, 200, { ok: true, verbose: VERBOSE, relay: relayStatus(), installer: installerStatus(), browser: browserStatus(), usb: usbStatus() });
        applyRelaySettings(b.relay, function (status) { json(res, 200, { ok: true, verbose: VERBOSE, relay: status, installer: installerStatus(), browser: browserStatus(), usb: usbStatus() }); });
    });
    // The mounted USB drives (#195), for the install sheet's "Where to install" picker.
    if (route === '/storages') return json(res, 200, { ok: true, usb: usbStorages(), enabled: usbWanted() });
    // The on-screen probe a tester runs once before the first USB install: does the 9013 daemon answer
    // at all, and what does it say for getAppList under the borrowed caller id. Never dlog on retail.
    if (route === '/usb/probe' && req.method === 'POST') return body(req, function (bodyErr, asked) { was9013.getAppList(function (err, status, b) {
        var swept = clearStaging(STAGING, Date.now());
        if (!swept.found) log('usb: check, the staging folder holds no package left from an earlier install');
        log('usb: check, the TV says about its storage: ' + (storageLine(asked && asked.storage) || 'nothing, the screen could not read it'));
        var said = String(b || '').replace(/\s+/g, ' ').trim();
        var drives = usbStorages();
        log('usb: check of the TV\'s 9013 installer (getAppList): ' + (err ? 'no answer: ' + err.message : 'status ' + status + ', ' + said.length + ' characters, app types in it: ' + (was9013.appTypes(b) || 'none named') + ', starts: ' + (said.slice(0, 600) || 'nothing'))
            + '; drives under ' + MEDIA_DIR + ': ' + (drives.length ? drives.map(function (d) { return d.label + (d.mount ? '' : ' (not a mount of its own)'); }).join(', ') : 'none'));
        logDrives('usb: check, ');
        // Where each app is, one line per app: the path tells an app on a drive from one on the TV.
        var where = err ? [] : was9013.places(b);
        where.forEach(function (a) { log('usb: check, where the TV\'s installer says the app is: ' + a.id + (a.title ? ' (' + a.title + ')' : '') + ' -> ' + (a.path || 'no path given') + (usbPlace(a.path, drives) ? ', on the USB drive' : '')); });
        if (!err && !where.length) log('usb: check, the TV\'s list gave no app with a path');
        if (!err) unlistedLines(b, function (lines) { lines.forEach(function (l) { log('usb: check, ' + l); }); });
        // The TV's own install log, when a drive holds it; and a folder for it on a drive that does not.
        var tl = tvLog(true);
        if (tl.made.length) log('usb: check, made a folder ' + waslog.FOLDER + ' on ' + tl.made.join(', ') + ': the TV copies its own install log into it when the drive is plugged in again or the TV restarts with it in');
        if (tl.have.length) {
            log('usb: check, the folder ' + waslog.FOLDER + ' on ' + tl.have.join(', ') + ' holds ' + tl.files + ' of the TV\'s log file(s), ' + tl.lines.length + ' line(s) about installs and app records'
                + (tl.files ? '' : '; the TV has not copied its log there (yet): pull the drive and plug it in again, or restart the TV with it in'));
            var byApp = waslog.lastByApp(tl.lines);
            for (var k in byApp) if (byApp.hasOwnProperty(k)) log('usb: check, the TV\'s own log, last word on ' + k + ' (' + byApp[k].at + '): ' + byApp[k].meaning);
            tl.lines.slice(-60).forEach(function (l) { log('usb: check, the TV\'s own log: ' + l.at + ' ' + l.text.slice(0, 200)); });
        }
        json(res, 200, { ok: !err && status === 200 && !!said, status: err ? null : status, length: said.length, error: err ? err.message : null, drives: drives,
                         tvLog: { made: tl.made, have: tl.have, files: tl.files, lines: tl.lines.length } });
        // Then the list once per type bit, for the log only: which bit holds the native apps says
        // which appType a .tpk takes on a drive, if this installer knows native apps at all.
        if (!err && status === 200 && !SWEEPING) {
            SWEEPING = true;
            was9013.sweep(function (lines) { SWEEPING = false; lines.forEach(function (l) { log('usb: check, the app list by type: ' + l); }); });
        }
    }); });
    if (route === '/logs') return json(res, 200, { logs: LOGS });
    if (route === '/uploads') return json(res, 200, { pending: publicUpload(), busy: UPLOAD_BUSY, backup: publicOffer(), restore: publicRestore(), auto: autoPublic(), pluginOffers: PLUGIN_OFFERS.length });
    // The plan for updates while TV-Store is closed (#157), and "the screen has shown what landed":
    // both from the screen only, with its token.
    if ((route === '/auto/plan' || route === '/auto/seen') && req.method === 'POST') return body(req, function (err, b) {
        if (err || !b || typeof b !== 'object') return json(res, 400, { ok: false, error: 'need { token, ... }' });
        if (!pageToken(b)) { log('auto: refused ' + route + ' without the token'); return json(res, 403, { ok: false, error: 'only the TV-Store screen may do that', code: 'NO_TOKEN' }); }
        if (route === '/auto/seen') { if (AUTO.landed.length) { AUTO.landed = []; saveAuto(); } return json(res, 200, { ok: true }); }
        json(res, 200, autoPlan(b));
    });
    // The screen's side of backup and restore (#146), each with the page token: other apps on the TV
    // reach this port too, and none of them gets the keys out or a backup in.
    if (/^\/backup\/(make|offer|take|apply|discard|page)$/.test(route) && req.method === 'POST') return bodyText(req, backup.MAX_BYTES + 65536, function (err, text) {
        var b = null; try { if (!err) b = JSON.parse(text); } catch (e) {}
        if (!b || typeof b !== 'object') return json(res, 400, { ok: false, error: 'need { token, ... }' });
        if (!pageToken(b)) { log('backup: refused ' + route + ' without the token'); return json(res, 403, { ok: false, error: 'only the TV-Store screen may do that', code: 'NO_TOKEN' }); }
        if (route === '/backup/make') { var made = backup.make(backupParts(b.page, b.app), { secrets: b.secrets !== false }); log('backup: handed to the TV-Store screen (for Apps2Samsung): ' + backupLine(made)); return json(res, 200, { ok: true, backup: made }); }
        if (route === '/backup/offer') return json(res, 200, backupOffer(b));
        if (route === '/backup/page') return json(res, 200, keepPage(b));
        if (route === '/backup/take') return json(res, 200, restoreTake(b.backup, 'Apps2Samsung'));
        if (route === '/backup/discard') { if (RESTORE && (!b.id || b.id === RESTORE.id)) { log('restore: the backup from ' + RESTORE.from + ' was not restored (declined on the TV)'); RESTORE = null; } return json(res, 200, { ok: true }); }
        restoreApply(b, function (err, r) { if (err) { log('restore: failed' + (err.code ? ' [' + err.code + ']' : '') + ': ' + err.message); return json(res, 200, { ok: false, error: err.message, code: err.code || null }); } json(res, 200, { ok: true, applied: r.applied, page: r.page }); });
    });
    if (route === '/upload/discard' && req.method === 'POST') return body(req, function () {
        if (UPLOAD_BUSY) return json(res, 409, { ok: false, error: 'that file is being installed' });
        if (UPLOAD) log('upload: ' + UPLOAD.name + ' discarded on the TV');
        if (UPLOAD) unlink(UPLOAD.path);
        UPLOAD = null; unlink(UPLOAD_FILE);
        json(res, 200, { ok: true });
    });
    if (iconHex && req.method === 'GET') return icons.serve(iconHex[1].toLowerCase(), res);
    // The TV-Store screen's side of the browser store (#101), with the page token like an upload: other
    // apps on the TV reach this port too, and none of them may feed browsers a store or take requests.
    if ((route === '/store/state' || route === '/store/ack') && req.method === 'POST') return body(req, function (err, b) {
        if (err || !b) return json(res, 400, { ok: false, error: 'need { token, state } or { token, id, status }' });
        if (!pageToken(b)) return json(res, 403, { ok: false, error: 'only the TV-Store screen may do that', code: 'NO_TOKEN' });
        if (route === '/store/state') return json(res, 200, storeState(b));
        var acked = storeAck(b);
        json(res, acked ? 200 : 400, acked ? { ok: true } : { ok: false, error: 'no such request, or a status that is not taken, done or failed' });
    });
    // Plugins (#206). Reading is open to this TV; a change needs the page's token, like the sources.
    if (route === '/plugins' && req.method === 'GET') return withPlugins(/fresh=1/.test(url.parse(req.url).query || ''), function (list) { json(res, 200, { ok: true, plugins: list }); });
    if (route === '/plugins/check' && req.method === 'POST') return body(req, function (err, b) {
        if (err) return json(res, 400, { ok: false, error: 'need { url }' });
        checkPlugin(b, function (err, d) { if (err) return json(res, 200, { ok: false, error: err.message, code: err.code }); json(res, 200, { ok: true, check: d }); });
    });
    if (route === '/plugins/add' && req.method === 'POST') return body(req, function (err, b) {
        if (err) return json(res, 400, { ok: false, error: 'need { url, token }' });
        if (!pageToken(b)) { log('plugins: refused an add without the token'); return json(res, 403, { ok: false, error: 'only the TV-Store screen may add a plugin', code: 'NO_TOKEN' }); }
        addPlugin(b, function (err, d) { if (err) return json(res, 200, { ok: false, error: err.message, code: err.code }); withPlugins(false, function (list) { json(res, 200, { ok: true, check: d, plugins: list }); }); });
    });
    if ((route === '/plugins/enable' || route === '/plugins/remove') && req.method === 'POST') return body(req, function (err, b) {
        var id = !err && b ? String(b.id || '') : '';
        if (!id) return json(res, 400, { ok: false, error: 'need { id, token }' });
        if (!pageToken(b)) return json(res, 403, { ok: false, error: 'only the TV-Store screen may change the plugins', code: 'NO_TOKEN' });
        var added = PLUGIN_STATE.added.filter(function (e) { return e.id === id; })[0];
        if (route === '/plugins/remove') {
            if (!added) return json(res, 200, { ok: false, error: 'only a plugin that was added by address can be removed; one from the catalog is turned off', code: 'PLUGIN_LISTED' });
            PLUGIN_STATE.added.splice(PLUGIN_STATE.added.indexOf(added), 1); delete PLUGIN_STATE.on[id]; delete PLUGIN_CACHE[added.url];
            log('plugins: ' + id + ' removed on the TV');
        } else {
            var on = b.enabled !== false;
            // Which list the switch is kept in depends on where the plugin comes from: one of the
            // catalog's is on unless turned off, an added one is off unless turned on.
            if (added) { if (on) PLUGIN_STATE.on[id] = true; else delete PLUGIN_STATE.on[id]; }
            else { if (on) delete PLUGIN_STATE.off[id]; else PLUGIN_STATE.off[id] = true; }
            log('plugins: ' + id + ' turned ' + (on ? 'on' : 'off') + ' on the TV');
        }
        savePlugins();
        withPlugins(false, function (list) { json(res, 200, { ok: true, plugins: list }); });
    });
    // The installer on this TV (#215): its switch, with the page's token like every other change.
    if (route === '/plugins/installer' && req.method === 'POST') return body(req, function (err, b) {
        if (err || !b || typeof b.enabled !== 'boolean') return json(res, 400, { ok: false, error: 'need { enabled: true|false, token }' });
        if (!pageToken(b)) return json(res, 403, { ok: false, error: 'only the TV-Store screen may change the plugins', code: 'NO_TOKEN' });
        iplugSwitch(b.enabled, function (err, st) { if (err) return json(res, 200, { ok: false, error: err.message, code: err.code || null, installerPlugin: iplugStatus() }); json(res, 200, { ok: true, installerPlugin: st }); });
    });
    if (route === '/plugins/offers' && req.method === 'POST') return body(req, function (err, b) {
        if (err || !pageToken(b)) return json(res, 403, { ok: false, error: 'only the TV-Store screen may do that', code: 'NO_TOKEN' });
        var list = PLUGIN_OFFERS; PLUGIN_OFFERS = [];
        json(res, 200, { ok: true, offers: list });
    });
    // Independent repositories (#82). Reading is open to this TV; a change needs the page's token,
    // like an upload, since other apps on the TV reach this port too.
    if (route === '/sources' && req.method === 'GET') return json(res, 200, { ok: true, sources: SOURCES.map(publicSource) });
    // Every source, in the order added; the enabled ones loaded and with their manifest when it verified.
    if (route === '/sources/catalog') return withSources(/fresh=1/.test(url.parse(req.url).query || ''), function (list) {
        json(res, 200, { ok: true, sources: SOURCES.map(function (s) {
            var r = list.filter(function (x) { return x.source === s; })[0] || {}, p = publicSource(s);
            p.error = r.error ? r.error.message : null; p.reason = r.error ? r.error.reason || null : null;
            p.manifest = r.verified ? r.verified.manifest : null;
            return p;
        }) });
    });
    if (route === '/sources/check' && req.method === 'POST') return body(req, function (err, b) {
        if (err) return json(res, 400, { ok: false, error: 'need { url, repositoryId, fingerprint }' });
        checkSource(b, function (err, s, v, had) { if (err) return json(res, 200, { ok: false, error: err.message, code: err.code, reason: err.reason || null }); json(res, 200, { ok: true, source: describe(s, v, had) }); });
    });
    if (route === '/sources/add' && req.method === 'POST') return body(req, function (err, b) {
        if (err) return json(res, 400, { ok: false, error: 'need { url, repositoryId, fingerprint, token }' });
        if (!pageToken(b)) { log('sources: refused an add without the token'); return json(res, 403, { ok: false, error: 'only the TV-Store screen may add a source', code: 'NO_TOKEN' }); }
        addSource(b, function (err, d) { if (err) return json(res, 200, { ok: false, error: err.message, code: err.code, reason: err.reason || null }); json(res, 200, { ok: true, source: d, sources: SOURCES.map(publicSource), sourceOf: sourceOfPackage() }); });
    });
    if ((route === '/sources/remove' || route === '/sources/enable') && req.method === 'POST') return body(req, function (err, b) {
        var s = !err && b ? sourceById(String(b.repositoryId || '')) : null;
        if (!s) return json(res, 400, { ok: false, error: 'no source with that repositoryId on this TV' });
        if (!pageToken(b)) return json(res, 403, { ok: false, error: 'only the TV-Store screen may change the sources', code: 'NO_TOKEN' });
        if (route === '/sources/remove') {
            SOURCES.splice(SOURCES.indexOf(s), 1); delete SOURCE_STATE[s.repositoryId];
            log('sources: removed ' + (s.name || s.repositoryId) + ' (' + s.repositoryId + ') on the TV; apps installed from it stay, without updates');
        } else {
            s.enabled = b.enabled !== false;
            if (!s.enabled) delete SOURCE_STATE[s.repositoryId];
            log('sources: ' + (s.name || s.repositoryId) + ' turned ' + (s.enabled ? 'on' : 'off') + ' on the TV');
        }
        saveSources();
        json(res, 200, { ok: true, sources: SOURCES.map(publicSource) });
    });
    if (route === '/pkgids' && req.method === 'GET') return pkgIds(function (ids, removed) { json(res, 200, { ok: true, ids: ids, renames: renames(), removed: removed, told: toldIds() }); });
    if (route === '/langs' && req.method === 'GET') return json(res, 200, { ok: true, languages: lang.list() });
    var langRoute = /^\/lang\/([a-z]{2,3})$/.exec(route);
    if (langRoute && req.method === 'GET') return lang.texts(langRoute[1], function (t) { t.ok = true; json(res, 200, t); });
    if (route === '/catalog') return withCatalog(function (err, cat) { if (err) { log('catalog: failed: ' + err.message); return json(res, 502, { ok: false, error: err.message }); } cors(res, 200, 'application/json'); res.end(cat.payload); });
    if (route === '/cert' && req.method === 'POST') return body(req, function (err, b) {
        var incoming = err ? [] : certs.normalize(b);
        if (!incoming.length) {
            log('cert: refused a handover that is not { authorKeyPem, authorCertPem, distributorKeyPem, distributorCertPem } or { certificates: [...] }');
            return json(res, 400, { ok: false, error: 'need { authorKeyPem, authorCertPem, distributorKeyPem, distributorCertPem } or { certificates: [ ... ] }' });
        }
        var store = certs.merge(loadCerts(), incoming);
        log('cert: received ' + incoming.length + ' signing certificate(s) from a head (' + incoming.map(certLabel).join(', ') + '); ' + store.certificates.length + ' on this TV now'
            + (store.tvDefault ? ', the default stays ' + certLabel(certById(store, store.tvDefault)) + ' (chosen on the TV)' : ''));
        saveCerts(store);
        json(res, 200, { ok: true, certFile: CERT_FILE, certError: CERT_FILE ? null : CERT_ERROR, certCount: store.certificates.length, certificates: certs.summary(store) });
    });
    // Settings on the TV (#78): pick the default profile, or drop one. { id } is the profile's id
    // from /ping's certificates.
    if ((route === '/cert/default' || route === '/cert/remove') && req.method === 'POST') return body(req, function (err, b) {
        var store = loadCerts(), id = !err && b && typeof b.id === 'string' ? b.id : '', c = certById(store, id);
        if (!c) return json(res, 400, { ok: false, error: 'no signing certificate with that id on this TV' });
        if (route === '/cert/default') { store = certs.setDefault(store, id); log('cert: ' + certLabel(c) + ' is the default now, chosen on the TV'); }
        else { store = certs.remove(store, id); forgetCert(id); log('cert: ' + certLabel(c) + ' (' + id.slice(0, 12) + ') removed on the TV; ' + store.certificates.length + ' left'); }
        saveCerts(store);
        json(res, 200, { ok: true, certReady: haveCerts(), certCount: store.certificates.length, certificates: certs.summary(store) });
    });
    // What the TV has installed, for the On the TV page (#142).
    if (route === '/tvapps' && req.method === 'GET') return listTvApps(function (err, apps) {
        if (err) { log('tvapps: ' + (err.code ? '[' + err.code + '] ' : '') + err.message); return json(res, 200, { ok: false, error: err.message, code: err.code || null }); }
        json(res, 200, { ok: true, apps: apps });
    });
    // Removing an app is for the person at the TV: with the page token, like an upload. This port
    // is open to the LAN and to every other app on the TV.
    if (route === '/uninstall' && req.method === 'POST') return body(req, function (err, b) {
        if (err || !b || typeof b.id !== 'string') return json(res, 400, { ok: false, error: 'need { token, id }' });
        if (!pageToken(b)) return json(res, 403, { ok: false, error: 'only the TV-Store screen may do that', code: 'NO_TOKEN' });
        uninstall(b, function (err, r) { if (err) { log('uninstall: failed' + (err.code ? ' [' + err.code + ']' : '') + ': ' + err.message); return json(res, 200, { ok: false, error: err.message, code: err.code || null }); } json(res, 200, { ok: true, result: r }); });
    });
    if (route === '/install' && req.method === 'POST') return body(req, function (err, b) {
        if (err || !b || !(b.url || b.upload)) return json(res, 400, { ok: false, error: 'need { url, file, appId } or { upload, token }' });
        if (AUTO_RUN) return json(res, 200, { ok: false, error: 'TV-Store is installing an update of ' + AUTO_RUN.name + ' that started while it was closed. Try again when it is done.', code: 'BUSY' });
        // One install of a package at a time. A second request for the one that is running (a second
        // press, or the browser sending the request again) would download over the file the first is
        // installing from.
        var running = String(b.upload || b.file || b.url);
        if (RUNNING[running]) return json(res, 200, { ok: false, error: 'TV-Store is still installing ' + (b.name || b.file || 'this app') + '. An install on a USB drive can take a few minutes; wait for it to finish.', code: 'BUSY' });
        RUNNING[running] = true;
        // An install can be silent for minutes (a .tpk tried on a USB drive waits for the TV's list
        // three times over). Node ends a connection that says nothing for 2 minutes, and the browser
        // then sends the request once more: a second install on top of the first. Not this one.
        try { req.socket.setTimeout(0); } catch (e) {}
        INSTALLS++;
        (b.upload ? installUpload : install)(b, function (err, r) { INSTALLS--; delete RUNNING[running]; err = spaceError(err, b); if (err) { log('install: failed' + (err.code ? ' [' + err.code + ']' : '') + ': ' + err.message); return json(res, 200, { ok: false, error: err.message, code: err.code || null }); } if (b.upload && r && r.packageId) toldAfterInstall({ packageId: r.packageId }); json(res, 200, { ok: true, result: r }); });
    });
    cors(res, 404, 'text/plain'); res.end('not found');
});
// The open connections, so a service that hands its port over (selfSurvived) can end them: close()
// alone waits for a keep-alive connection of the page.
var SOCKETS = [];
SERVER.on('connection', function (s) {
    SOCKETS.push(s);
    s.on('close', function () { var i = SOCKETS.indexOf(s); if (i >= 0) SOCKETS.splice(i, 1); });
});
// A port that is taken is most likely held by the service of the TV-Store copy an update just
// replaced (#41). It says so in the log and keeps trying: every second for half a minute, then
// every ten seconds, since an older service never lets go and only ends with a restart of the TV.
// Each time it asks the holder to let go (askHandOver): a TV-Store from 0.3.49 on does.
var LISTEN_TRIES = 0, LISTEN_SINCE = Date.now(), LISTENING = false;
SERVER.on('error', function (e) {
    if (RECLAIMING) { RECLAIMING = false; return log('service: stays without port ' + PORT + ': ' + (e.code || e.message)); }
    if (HANDED_OVER) return;
    if (e.code !== 'EADDRINUSE' || LISTENING) return log('service: ' + (e.code ? e.code + ' ' : '') + e.message);
    if (LISTEN_TRIES === 0) log('service: port ' + PORT + ' is taken, most likely by the service of the TV-Store copy that was just updated; trying again until it lets go (a restart of the TV ends it too)');
    askHandOver();
    setTimeout(function () { if (!HANDED_OVER) listen(); }, ++LISTEN_TRIES <= 30 ? 1000 : 10000);
});
function listen() { SERVER.listen(PORT, '0.0.0.0'); }
SERVER.on('listening', function () {
    LISTENING = true;
    if (RECLAIMING) { RECLAIMING = false; HANDED_OVER = false; LISTEN_TRIES = 0; writeToken(); readSelfMark(); log('service: started again, has port ' + PORT + ' back'); }
    if (LISTEN_TRIES) readSelfMark();
    if (LISTEN_TRIES) log('service: port ' + PORT + ' came free after ' + Math.round((Date.now() - LISTEN_SINCE) / 1000) + ' s');
    log('TV-Store service on port ' + PORT + ', v' + VERSION + ', node ' + process.version + ' ' + process.arch + ', this TV ' + ownIp() + ', data ' + DATA_DIR + (VERBOSE ? ', verbose logging on' : ''));
    // A marker from the last run: it ended inside a wascmd call (the Tizen 9 start-up crash of
    // #67 and #68, or TV-Store closed mid-install), so this TV keeps to sdbd until Settings says
    // otherwise. Nothing is started here: a probe at start-up is what took the service down.
    if (WASCMD_DIED && installerMode() === 'auto' && !INSTALLER_CFG.off) wascmdOff('the last run of this service ended while wascmd was running (started ' + WASCMD_DIED + ')');
    log('installer: ' + installerLine());
    iplugProbe();
    if (SELF_UPDATE) log('self-update: the last run sent an update of TV-Store' + (SELF_UPDATE.to ? ' to v' + SELF_UPDATE.to : '') + ' at ' + SELF_UPDATE.at + ' and was stopped; the page says whether it landed');
    logPlatform();
    if (RELAY_CFG.enabled) { log('relay: enabled, starting on port ' + RELAY_CFG.port); startRelay(); }
    if ((!RELAY_CFG.chosen && !RELAY_CFG.enabled) || !DUID) setTimeout(probeLoopback, 1000);
    // Nothing asked for anything by then: TV-Store is closed (#157).
    setTimeout(function () { noteBootStart(); autoRound(1); }, AUTO_WAIT);
});
listen();

module.exports.onStart = function () { log('service onStart'); startedAgain(); };
module.exports.onRequest = function () { log('service onRequest'); startedAgain(); };
// Samsung's guide calls the last hook onExit, Tizen's onStop. The process can go on without this
// service, so it closes its ports itself.
module.exports.onExit = module.exports.onStop = function () { handOver('service: the TV ends it'); };
