/* An install the TV refuses, on the install screen, against the real page script (page-harness.js).
 * The TV's answer moves the steps on before the page knows it was a no, so the tick sat on
 * "Installing on the TV" and the cross on "Ready to open". The cross belongs on the step that
 * failed. And the screen shows the log's address with its code right there: that is what a bug
 * report needs, and it was at the end of Settings only. A failure that is a question (another
 * certificate: remove the old copy?) keeps its own buttons and gets no log. */
'use strict';
var harness = require('./page-harness.js'), page = harness.page, fail = harness.fail;

function asset(name, pkg, version) {
    return { name: name, browser_download_url: 'https://dl.test/' + name, digest: 'sha256:' + new Array(65).join('a'), package_id: pkg, app_id: pkg + '.App', package_version: version };
}
var CATALOG = { schemaVersion: 1, generatedAt: '2027-01-01T10:00:00Z', providers: [{ id: 'moonfin', ok: true, url: 'https://api.github.com/repos/x/moonfin/releases', releases: [{ assets: [asset('Moonfin.wgt', 'MoonPkg001', '1.1.0')] }] }] };
var REFUSED = 'The TV refused the package [118, -22]: Security error : :Invalid function parameter was given:<2>';
// The page reads only the lines written after the install began, so these carry the time they are asked at.
function logs() {
    var at = new Date(Date.now() + 1000).toISOString();
    return [at + ' install: downloaded 36408999 bytes, SHA-256 matches the signed catalog; signing',
        at + ' install: signed with \u2018PC - Public\u2019 (Public) in 15 s, 37211418 bytes',
        at + ' install: vd_appinstall reply: install MoonPkg001.App install start installing[9]',
        at + ' install: failed [INSTALL_FAILED]: ' + REFUSED];
}

function run(said, then) {
    var p = page({ catalog: CATALOG, installed: { A2STVStore: '0.0.0' }, answer: function (method, path) {
        if (path === '/ping') return { ok: true, certReady: true, certificates: [{ name: 'PC', level: 'public' }], browser: { enabled: true }, sourceOf: {}, remembered: {}, userSettings: {}, ownIp: '10.0.0.5' };
        if (path.indexOf('/logs') === 0) return { ok: true, logs: logs() };
        if (path === '/install') return said;
    } });
    p.settle(function () {
        p.press('', { 'data-app': 'p:moonfin' });
        p.settle(function () {
            p.press('', { 'data-act': 'install' });
            p.settle(function () { then(p.html('sheet')); });
        });
    });
}
// The rows of the steps table: the icon class and the text of each.
function rows(sh) {
    var out = [], re = /<div class="trow[^"]*"><span class="ico (\w+)">.*?<\/span><span style="flex:1">([^<]*)<\/span>/g, m;
    while ((m = re.exec(sh)) !== null) out.push(m[1] + ' ' + m[2]);
    return out;
}

var WD = setTimeout(function () { fail('watchdog (10 s)'); }, 10000);
run({ ok: false, code: 'INSTALL_FAILED', error: REFUSED }, function (sh) {
    if (sh.indexOf('Install failed') < 0) fail('the refused install shows no failure: ' + sh.slice(0, 300));
    var r = rows(sh);
    if (r.length !== 4) fail('expected four steps, got ' + JSON.stringify(r));
    if (r[0] !== 'done Downloaded' || r[1] !== 'done Checked and signed for this TV') fail('the first two steps are done: ' + JSON.stringify(r));
    if (r[2] !== 'fail Installing on the TV') fail('the cross belongs on the install step, got ' + JSON.stringify(r[2]));
    if (r[3] !== 'wait Ready to open') fail('Ready to open never started, got ' + JSON.stringify(r[3]));
    if (sh.indexOf('the TV is doing this part') >= 0) fail('the failed step still says the TV is doing this part');
    if (sh.indexOf('http://10.0.0.5:8077/log.txt') < 0 || sh.indexOf('The TV-Store log') < 0) fail('the failed install does not show where the log is');
    if (sh.indexOf('data-act="retryjob"') < 0) fail('Try again is gone');
    run({ ok: false, code: 'CERT_MISMATCH', error: 'another certificate' }, function (q) {
        if (q.indexOf('data-act="replacejob"') < 0) fail('a certificate mismatch asks to remove the old copy: ' + q.slice(0, 300));
        if (q.indexOf('/log.txt') >= 0) fail('a question is not a bug report: no log on it');
        if (rows(q)[2] !== 'fail Installing on the TV') fail('the cross of a mismatch belongs on the install step too, got ' + JSON.stringify(rows(q)[2]));
        clearTimeout(WD);
        console.log('PASS');
        console.log('  a refused install puts the cross on "Installing on the TV", and "Ready to open" stays waiting');
        console.log('  the failed screen shows the log\'s address; a certificate question does not');
        process.exit(0);
    });
});
