// An installer on the TV: the second kind of plugin. See docs/plugins.md, "An installer on the TV".
//
// This is a program that runs on the TV itself, as root, and answers TV-Store on a socket. It is
// not fetched from anywhere and it has no plugin.json: whoever listens on the socket is the
// installer, and the person at the TV turns it on under Settings, Plugins.
//
// The file has two parts. The lower half is the protocol: one line of JSON in, one line of JSON
// back, one request per connection. Copy it as it is, or write the same in the language your
// program is in; it is about sixty lines. The upper half, `installer`, is yours: who you are and
// what your program does with a package. As it stands it installs nothing: it keeps a list in
// memory and says yes, so you can watch TV-Store talk to it.
//
//   node installer.js /run/tv-store/installer.sock
//
// TV-Store only takes that socket when root owns it. For a try on a PC, start TV-Store's service
// with A2S_INSTALLER_SOCKET=/some/path and this file with the same path.
//
// ES5, so it runs on the Node of any TV (4.4.3 on a 2019 set) as well.
'use strict';
var net = require('net');
var fs = require('fs');

// A refusal: a code from the list in docs/plugins.md and a sentence for the person at the TV.
function refuse(code, message, log) { var e = new Error(message); e.code = code; e.log = log || ''; return e; }

// ---- your part -----------------------------------------------------------------------------------
var pretend = {};   // package id -> { app, package, name, version, type }: what this example "installed"

var installer = {
    // Who you are. TV-Store shows name, by, version and about before the person turns you on.
    hello: {
        id: 'example-installer',          // 2 to 32 of a-z 0-9 -: TV-Store keeps your switch under it
        name: 'Example installer',
        by: 'Someone',
        version: '0.1.0',
        about: 'Installs nothing. It shows how an installer talks to TV-Store.',
        // true: you sign the package yourself, TV-Store hands it over as it was downloaded and the
        // TV needs no certificates from Apps2Samsung. false: TV-Store signs it first, with the
        // certificates the TV was armed with, and you only install the signed file.
        signs: true,
        levels: ['public', 'partner'],    // with signs: what you can sign
        // author: '<sha-256 of your author certificate, hex>',   with signs: lets TV-Store update itself through you
        prompts: false,                   // true: you ask on the TV's screen before every install or removal
        types: ['wgt', 'tpk'],            // add 'apk' when you can install an Android app: it then comes as it was sent
        methods: ['install', 'uninstall', 'list'],   // install is required, the other two are yours to offer
        maxBytes: 0,                      // the largest package you take; 0 for no limit
        waitMs: 300000                    // how long TV-Store waits for an install, 30 s to 15 min
    },

    // q: { path, type, package, app, name, version, signed, waitMs }
    // path is the package on the TV's storage, readable by root. signed says whether TV-Store
    // signed it (always false when you sign). Answer done(null, { package, version, signed, log })
    // or done(refuse(code, message, log)). Put the TV's own installer words in log when you have
    // them ("install failed[118, -12], reason: ..."): TV-Store reads them and says what they mean.
    install: function (q, done) {
        if (!fs.existsSync(q.path)) return done(refuse('REFUSED', 'the package is not at ' + q.path));
        pretend[q.package] = { app: q.app || q.package, package: q.package, name: q.name, version: q.version, type: q.type };
        done(null, { package: q.package, version: q.version, signed: true, log: 'install completed' });
    },

    // q: { package, app, name, waitMs }. An app that is not there: refuse('NOT_INSTALLED', ...).
    uninstall: function (q, done) {
        if (!pretend[q.package]) return done(refuse('NOT_INSTALLED', q.package + ' is not on this TV'));
        delete pretend[q.package];
        done(null, { log: 'uninstall completed' });
    },

    // Every app on the TV, yours and the TV's own: [{ app, package, name, version, type, removable, size }].
    list: function (q, done) {
        done(null, { apps: Object.keys(pretend).map(function (k) { var p = pretend[k]; return { app: p.app, package: p.package, name: p.name, version: p.version, type: p.type, removable: true, size: 0 }; }) });
    }
};

// ---- the protocol: copy as it is -------------------------------------------------------------------
var PROTOCOL = 1;

// Listens on `path` and answers with `inst` (an object like `installer` above). Returns the server.
function serve(path, inst, cb) {
    try { fs.unlinkSync(path); } catch (e) {}
    var server = net.createServer(function (conn) {
        var text = '', answered = false;
        function reply(o) {
            if (answered) return;
            answered = true;
            try { conn.end(JSON.stringify(o) + '\n'); } catch (e) {}
        }
        conn.on('error', function () {});
        conn.on('data', function (d) {
            text += d.toString('utf8');
            var nl = text.indexOf('\n');
            if (nl < 0) { if (text.length > 65536) conn.destroy(); return; }
            var q;
            try { q = JSON.parse(text.slice(0, nl)); } catch (e) { return reply({ tvstore: PROTOCOL, ok: false, code: 'FAILED', message: 'that was not JSON' }); }
            function out(o) { o.tvstore = PROTOCOL; reply(o); }
            if (!q || q.tvstore !== PROTOCOL) return out({ ok: false, code: 'FAILED', message: 'this installer speaks version ' + PROTOCOL + ' of the TV-Store installer protocol' });
            if (q.method === 'hello') { var h = { ok: true }; Object.keys(inst.hello).forEach(function (k) { h[k] = inst.hello[k]; }); return out(h); }
            if (inst.hello.methods.indexOf(q.method) < 0 || typeof inst[q.method] !== 'function') return out({ ok: false, code: 'FAILED', message: 'this installer does not know "' + q.method + '"' });
            inst[q.method](q, function (err, r) {
                if (err) return out({ ok: false, code: err.code || 'FAILED', message: err.message, log: err.log || '' });
                var o = { ok: true };
                Object.keys(r || {}).forEach(function (k) { o[k] = r[k]; });
                out(o);
            });
        });
    });
    server.listen(path, function () {
        // TV-Store's service is not root: it must be allowed to connect.
        try { fs.chmodSync(path, 438); } catch (e) {}   // 0666
        if (cb) cb(server);
    });
    return server;
}

module.exports = { serve: serve, refuse: refuse, installer: installer, PROTOCOL: PROTOCOL };

if (require.main === module) {
    var at = process.argv[2] || '/run/tv-store/installer.sock';
    serve(at, installer, function () { console.log(installer.hello.name + ' listens on ' + at); });
}
