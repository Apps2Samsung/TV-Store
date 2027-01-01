/* Every language file in lang/ (docs/translations.md) against the page it translates:
 *   - it is what lang.js reads: its own language, texts as strings, nothing dropped;
 *   - every key is a text the page still has, letter for letter. A text that was reworded in
 *     app.js shows in English on the TV from then on, so it fails here instead, with the key;
 *   - a text with values ({0}, {1}) names the same values in the translation.
 * It also says how much of the page each file covers; that is a count, not a failure. */
'use strict';
var fs = require('fs'), path = require('path');
var lang = require('../tizen-app/service/lang.js');

var ROOT = path.join(__dirname, '..'), DIR = path.join(ROOT, 'lang');
function unescaped(src) { return src.replace(/\\u([0-9a-fA-F]{4})/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); }).replace(/\\'/g, '\''); }
var app = unescaped(fs.readFileSync(path.join(ROOT, 'tizen-app', 'js', 'app.js'), 'utf8'));
function inPage(key) { return app.indexOf('\'' + key + '\'') >= 0 || app.indexOf('"' + key + '"') >= 0; }
function values(s) { return (s.match(/\{\d\}/g) || []).sort().join(''); }

// The texts the page puts through tr() or tt() with the text written out, for the count.
var known = {}, m, re = /\bt[rt]\((?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g;
while ((m = re.exec(app)) !== null) known[m[1] !== undefined ? m[1] : m[2]] = true;
var total = Object.keys(known).length;

var problems = [], lines = [];
fs.readdirSync(DIR).sort().forEach(function (f) {
    var code = (/^([a-z]{2,3})\.json$/.exec(f) || [])[1];
    if (!code) { if (f !== 'README.md') problems.push('lang/' + f + ': a language file is named <code>.json, like es.json'); return; }
    var raw = fs.readFileSync(path.join(DIR, f), 'utf8'), obj;
    try { obj = JSON.parse(raw); } catch (e) { problems.push('lang/' + f + ': not JSON (' + e.message + ')'); return; }
    var got = lang.read(obj, code);
    if (!got) { problems.push('lang/' + f + ': needs "language": "' + code + '" and "texts": { "English": "translation" }'); return; }
    if (raw.indexOf('\u2014') >= 0) problems.push('lang/' + f + ': an em dash; TV-Store writes none');
    var keys = Object.keys(obj.texts), hit = 0;
    keys.forEach(function (k) {
        var v = obj.texts[k];
        if (!got.texts.hasOwnProperty(k)) return problems.push('lang/' + f + ': ' + JSON.stringify(k) + ' is not a usable text (empty, not a string, too long, or with < or >)');
        if (!inPage(k)) return problems.push('lang/' + f + ': ' + JSON.stringify(k) + ' is no longer a text of TV-Store: it was reworded or removed in tizen-app/js/app.js');
        if (values(k) !== values(v)) problems.push('lang/' + f + ': ' + JSON.stringify(k) + ' has the values ' + (values(k) || 'none') + ', its translation ' + (values(v) || 'none'));
        if (known[k]) hit++;
    });
    lines.push('  ' + code + ' (' + got.name + '): ' + keys.length + ' texts, ' + hit + ' of the ' + total + ' the page puts through tr()');
});

if (problems.length) { console.error('FAIL:\n  ' + problems.join('\n  ')); process.exit(1); }
console.log('PASS: the language files match the page\n' + lines.join('\n'));
