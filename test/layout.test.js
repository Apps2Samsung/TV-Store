/* Long translations against the real page (#231): no text may leave the screen or its box, and
 * what ends in an ellipsis has to show in full with the focus on it.
 *
 * The real tizen-app/index.html and js/app.js are opened in a headless Chrome (or Chromium, or
 * Edge) at 1920x1080, on a stand-in TV and service (test/layout/stand-in.js), once per screen
 * (test/layout/scenes.js) and per language, and measured there (test/layout/measure.js):
 *   - a pseudo language, made here from every text in app.js: a sentence about 40% longer, a
 *     short label up to twice as long;
 *   - every language file in lang/.
 *
 *   node test/layout.test.js                       every screen, every language
 *   node test/layout.test.js --lang=es --scene=tv  one language (qps is the pseudo one, en none), one screen
 *   node test/layout.test.js --shots=<folder>      also a picture of every screen, <language>-<scene>.png
 *   LAYOUT_BROWSER=<path>                          the browser to use; Edge on Windows works from WSL
 *
 * It needs a browser, so it is skipped on the TV's Node 4.4.3, and on a machine without one; in CI
 * a missing browser fails. The fonts of the machine are not the TV's, which is why the pseudo
 * language leaves a margin. Written so that Node 4 can read it: no async functions, no arrows.
 */
'use strict';
var fs = require('fs'), path = require('path'), os = require('os'), vm = require('vm'), cp = require('child_process');

var ROOT = path.join(__dirname, '..'), APP = path.join(ROOT, 'tizen-app'), HERE = path.join(__dirname, 'layout');
var PARALLEL = 4;

if (parseInt(process.versions.node, 10) < 8) { console.log('SKIP: the layout test drives a browser, which this Node (' + process.version + ') is too old for'); return; }

var args = {};
process.argv.slice(2).forEach(function (a) { var m = /^--([a-z]+)(?:=(.*))?$/.exec(a); if (m) args[m[1]] = m[2] === undefined ? true : m[2]; });

// ---- the browser ------------------------------------------------------------------------------
function findBrowser() {
    if (process.env.LAYOUT_BROWSER) return process.env.LAYOUT_BROWSER;
    var names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'];
    for (var i = 0; i < names.length; i++) {
        try { var p = cp.execFileSync('which', [names[i]], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); if (p) return p; } catch (e) {}
    }
    var files = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
                 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
                 '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe', '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'];
    for (var j = 0; j < files.length; j++) if (fs.existsSync(files[j])) return files[j];
    return '';
}
var browser = findBrowser();
if (!browser) {
    if (process.env.CI) { console.error('FAIL: no Chrome, Chromium or Edge on this machine, and the layout test needs one'); process.exit(1); }
    console.log('SKIP: no Chrome, Chromium or Edge found; set LAYOUT_BROWSER to run the layout test');
    return;
}
// A Windows browser started from WSL reads Windows paths, and keeps its profile on a Windows drive.
var fromWsl = /\.exe$/i.test(browser) && process.platform === 'linux';
function wsl(flag, p) { return cp.execFileSync('wslpath', [flag, p]).toString().trim(); }
function forBrowser(p) { return fromWsl ? wsl('-w', p) : p; }
function urlOf(p) { var w = forBrowser(p).replace(/\\/g, '/'); return 'file://' + (/^\/\//.test(w) ? w.slice(2) : (w.charAt(0) === '/' ? '' : '/') + w).split('/').map(encodeURIComponent).join('/').replace(/%3A/g, ':'); }
var tmpBase = fromWsl ? wsl('-u', cp.execFileSync('cmd.exe', ['/c', 'echo %TEMP%'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()) : os.tmpdir();
var work = fs.mkdtempSync(path.join(tmpBase, 'tvstore-layout-'));
function cleanUp() { try { (function rm(d) { fs.readdirSync(d).forEach(function (f) { var p = path.join(d, f); if (fs.lstatSync(p).isDirectory()) rm(p); else fs.unlinkSync(p); }); fs.rmdirSync(d); })(work); } catch (e) {} }

// ---- the languages ----------------------------------------------------------------------------
// Every text written out in app.js, as the page would look it up. A string that is no text of the
// page is never looked up, so taking every string costs nothing and misses no text.
function pageTexts() {
    var src = fs.readFileSync(path.join(APP, 'js', 'app.js'), 'utf8'), out = {}, m;
    var re = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g;
    while ((m = re.exec(src)) !== null) {
        var s; try { s = new Function('return ' + m[0])(); } catch (e) { continue; }
        if (typeof s === 'string' && /[A-Za-z]{2}/.test(s) && !/[<>]/.test(s) && s.length <= 1000) out[s] = true;
    }
    return Object.keys(out);
}
// Longer the way translations are: a sentence by about 40%, a short label by more (a word of six
// letters is often twice as long in another language), what runs to a paragraph by less. A
// one-word text grows as a word, a sentence gets more words. The values ({0}) and what a text
// ends in (a colon, an arrow) stay where they are.
var FILL = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua '.split(' ');
function growth(n) { return n <= 10 ? 1 : n <= 20 ? 0.8 : n <= 30 ? 0.6 : n <= 70 ? 0.4 : 0.3; }
function pseudo(s) {
    var m = /^([\s\S]*?)([^A-Za-z0-9}]*)$/.exec(s), body = m[1], tail = m[2];
    var letters = body.replace(/\{\d\}/g, '').length, more = Math.max(3, Math.ceil(letters * growth(letters)));
    if (!/\s/.test(body.trim())) return body + new Array(more + 1).join('\u00e9') + tail;
    var add = '', i = 0;
    while (add.length < more) add += ' ' + FILL[i++ % (FILL.length - 1)];
    return body + add.slice(0, Math.max(more, 4)).replace(/\s+$/, '') + tail;
}
function languages() {
    var list = [{ language: 'qps', texts: {} }];
    pageTexts().forEach(function (k) { list[0].texts[k] = pseudo(k); });
    fs.readdirSync(path.join(ROOT, 'lang')).sort().forEach(function (f) {
        var code = (/^([a-z]{2,3})\.json$/.exec(f) || [])[1];
        if (!code) return;
        var obj = JSON.parse(fs.readFileSync(path.join(ROOT, 'lang', f), 'utf8'));
        // The keys of the real languages are texts of the page for certain: the pseudo language has them all.
        Object.keys(obj.texts).forEach(function (k) { if (!list[0].texts[k]) list[0].texts[k] = pseudo(k); });
        list.push({ language: code, texts: obj.texts });
    });
    list.push({ language: 'en', texts: {} });
    return list.filter(function (l) { return args.lang ? l.language === args.lang : l.language !== 'en'; });
}

// ---- the page, as the browser gets it -----------------------------------------------------------
// index.html as it is, with the stand-in TV before the page's script and the measuring after it.
function pageFor(lang) {
    var html = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
    if (html.indexOf('<script src="js/app.js"></script>') < 0) throw new Error('index.html no longer loads js/app.js the way the layout test expects');
    html = html.replace(/<script src="\$WEBAPIS[^>]*><\/script>/, '')
        .replace('<script src="js/qrcode.js"></script>', '<script src="texts-' + lang.language + '.js"></script><script src="scenes.js"></script><script src="stand-in.js"></script><script src="js/qrcode.js"></script>')
        .replace('<script src="js/app.js"></script>', '<script src="js/app.js"></script><script src="measure.js"></script>');
    fs.writeFileSync(path.join(work, 'texts-' + lang.language + '.js'), 'window.LAYOUT_TEXTS = ' + JSON.stringify({ language: lang.language === 'en' ? '' : lang.language, texts: lang.texts }).replace(/</g, '\\u003c') + ';');
    fs.writeFileSync(path.join(work, lang.language + '.html'), html);
}
function copy(from, to) { fs.writeFileSync(to, fs.readFileSync(from)); }
fs.mkdirSync(path.join(work, 'js'));
['app.js', 'qrcode.js'].forEach(function (f) { copy(path.join(APP, 'js', f), path.join(work, 'js', f)); });
['scenes.js', 'stand-in.js', 'measure.js'].forEach(function (f) { copy(path.join(HERE, f), path.join(work, f)); });
if (fs.existsSync(path.join(APP, 'icon.png'))) copy(path.join(APP, 'icon.png'), path.join(work, 'icon.png'));

// The scenes, read the way the browser reads them.
var sceneWin = {}; sceneWin.window = sceneWin;
vm.runInNewContext(fs.readFileSync(path.join(HERE, 'scenes.js'), 'utf8'), sceneWin);
var scenes = Object.keys(sceneWin.LAYOUT_SCENES).filter(function (n) { return !args.scene || String(args.scene).split(',').indexOf(n) >= 0; });
if (!scenes.length) { console.error('FAIL: no scene ' + args.scene); cleanUp(); process.exit(1); }
// How long the page's clocks have to run for a scene: its start, its steps, the measuring.
function budget(name) {
    var ms = 4000 + 800 + 3000;
    sceneWin.LAYOUT_SCENES[name].steps.forEach(function (s) { ms += /^wait:/.test(s) ? parseInt(s.slice(5), 10) : 400; });
    return ms;
}

// ---- the runs ---------------------------------------------------------------------------------
var shots = args.shots ? path.resolve(String(args.shots)) : '';
if (shots && !fs.existsSync(shots)) fs.mkdirSync(shots);
function chrome(slot, more, url, cb) {
    var profile = path.join(work, 'profile-' + slot);
    var a = ['--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
             '--force-device-scale-factor=1', '--window-size=1920,1080', '--user-data-dir=' + forBrowser(profile)].concat(more, [url]);
    cp.execFile(browser, a, { maxBuffer: 64 * 1024 * 1024, timeout: 180000 }, function (err, stdout) { cb(err, String(stdout || '')); });
}
function runOne(slot, job, done) {
    var url = urlOf(path.join(work, job.lang + '.html')) + '?scene=' + encodeURIComponent(job.scene);
    chrome(slot, ['--virtual-time-budget=' + budget(job.scene), '--dump-dom'], url, function (err, out) {
        var m = /<pre id="layout-result"[^>]*>([^<]*)<\/pre>/.exec(out);
        if (!m) { job.error = 'the browser gave no result' + (err ? ' (' + String(err.message).split('\n')[0] + ')' : ''); return done(); }
        job.result = JSON.parse(decodeURIComponent(m[1]));
        if (!shots) return done();
        var png = path.join(fromWsl ? work : shots, job.lang + '-' + job.scene + '.png');
        chrome(slot, ['--virtual-time-budget=' + budget(job.scene), '--screenshot=' + forBrowser(png)], url + '&shot=1', function () {
            if (fromWsl && fs.existsSync(png)) { copy(png, path.join(shots, path.basename(png))); fs.unlinkSync(png); }
            done();
        });
    });
}

var langs = languages(), jobs = [];
if (!langs.length) { console.error('FAIL: no language ' + args.lang); cleanUp(); process.exit(1); }
langs.forEach(function (l) { pageFor(l); scenes.forEach(function (s) { jobs.push({ lang: l.language, scene: s }); }); });
console.log('layout: ' + scenes.length + ' screens x ' + langs.map(function (l) { return l.language; }).join(', ') + ', in ' + path.basename(browser));

var next = 0, running = 0;
function pump(slot) {
    if (next >= jobs.length) { if (!running) report(); return; }
    var job = jobs[next++];
    running++;
    runOne(slot, job, function () { running--; pump(slot); });
}
for (var s = 0; s < Math.min(PARALLEL, jobs.length); s++) pump(s);

function report() {
    cleanUp();
    var bad = 0, lines = [];
    jobs.forEach(function (j) {
        var where = j.lang + ' ' + j.scene + ': ';
        if (j.error) { bad++; lines.push(where + j.error); return; }
        j.result.stepsFailed.forEach(function (f) { bad++; lines.push(where + 'the walk to this screen broke at ' + f); });
        j.result.problems.forEach(function (p) { bad++; lines.push(where + p.kind + '  ' + p.where + (p.note ? '  (out of ' + p.note + ')' : '') + '  +' + p.by + 'px  ' + JSON.stringify(p.text)); });
    });
    if (bad) {
        console.error('FAIL: ' + bad + ' texts do not fit (kinds: test/layout/measure.js)\n  ' + lines.join('\n  '));
        // The same element in many screens, counted once: the short list to work from.
        var kinds = {};
        jobs.forEach(function (j) { ((j.result && j.result.problems) || []).forEach(function (p) { var k = j.lang + ' ' + p.kind + '  ' + p.where.split(' > ').slice(-2).join(' > '); kinds[k] = (kinds[k] || 0) + 1; }); });
        console.error('by element:\n  ' + Object.keys(kinds).sort().map(function (k) { return k + '  x' + kinds[k]; }).join('\n  '));
        process.exit(1);
    }
    console.log('PASS: every text fits, on ' + jobs.length + ' screens' + (shots ? '; pictures in ' + shots : ''));
}
