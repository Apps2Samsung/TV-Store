/* The TV's own install log, read off a USB drive. Pure, so test/waslog.test.js covers every reading.
 * ES5 for the TV's Node 4.4.3.
 *
 * A TV's firmware (T-KTSU2UABC, a 2020 set; read, not seen on a TV): the app service
 * (org.tizen.webappservice) writes what it does to files of its own, was_<n>.log, one line per
 * event as "2026-12-31T02:01:15:>[Installer][end]AbCdEfGhIj.App install error[118]". On a retail
 * set, when a USB drive is plugged in (or is in at start-up) and has a folder Log at its top, the
 * app service copies those files into it. No developer access is involved, so this is the one way
 * to read the TV's own reason for something TV-Store could not hear: an update of TV-Store itself
 * (the relay goes down with it), or an app the package manager has and no list shows.
 *
 * The lines that matter here:
 *   [Installer][start] install <id> / update <id> / uninstall <id>
 *   [Installer][end]<id> install success | install error | install error[<code>] | pre-check error
 *                       | uninstall success | uninstall error[<code>] | download error | installing
 *   [Installer][recovery] remove <id>      the app service dropped its record at start-up
 *   [AppInfo] App <id> need reset          the record is there and hidden since a Smart Hub reset
 *   [AppInfo] App <id> is not avaliable    the record is there and hidden: its USB drive is not seen
 *   [AppInfo]App <id> is not found         no record at all
 */
'use strict';
var codes = require('./codes.js');

var FOLDER = 'Log';
var FILE = /^was_\d*\.log$/i;
var LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}):>(.*)$/;

// text -> [{ at, text }] for the lines about installs and app records, in the file's order.
function parse(text) {
    var out = [];
    String(text || '').replace(/\r/g, '').split('\n').forEach(function (raw) {
        var m = LINE.exec(raw.trim());
        if (!m) return;
        if (/^\[(Installer|AppInfo|Reset|FactoryReset)\]/.test(m[2])) out.push({ at: m[1], text: m[2].trim() });
    });
    return out;
}

// What one line means for the app it names: { id, kind, code, meaning } or null for a line that is
// about no single app. kind: 'start', 'ok', 'failed', 'hidden-reset', 'hidden-drive', 'no-record', 'dropped'.
function read(line) {
    var t = String((line && line.text) || line || ''), m;
    if ((m = /^\[Installer\]\[start\]\s*(install|update|uninstall|download)\s+(\S+)/.exec(t))) return { id: m[2], kind: 'start', code: null, meaning: 'the TV started to ' + m[1] + ' it' };
    if ((m = /^\[Installer\]\[end\]\s*(\S+)\s+(install|uninstall) success/.exec(t))) return { id: m[1], kind: 'ok', code: null, meaning: 'the TV finished the ' + m[2] };
    if ((m = /^\[Installer\]\[end\]\s*(\S+)\s+success/.exec(t))) return { id: m[1], kind: 'ok', code: null, meaning: 'the TV put the app back after a reset' };
    if ((m = /^\[Installer\]\[end\]\s*(\S+)\s+(install|uninstall) error(?:\[(-?\d+)\])?/.exec(t))) {
        var n = m[3] === undefined ? null : parseInt(m[3], 10), words = n === null ? '' : codes.serviceMeaning(n);
        return { id: m[1], kind: 'failed', code: n, meaning: 'the TV\'s ' + m[2] + ' failed' + (n === null ? '' : ' with code ' + n + (words ? ': ' + words : n === codes.INSTALLER_REFUSED ? ': the package installer refused it' : '')) };
    }
    if ((m = /^\[Installer\]\[end\]\s*(\S+)\s+pre-check error/.exec(t))) return { id: m[1], kind: 'failed', code: null, meaning: 'the TV turned the install down before it began (no room, a file it could not read, or a folder it does not accept)' };
    if ((m = /^\[Installer\]\[end\]\s*(\S+)\s+(download error|DLD request error)/.exec(t))) return { id: m[1], kind: 'failed', code: null, meaning: 'the TV could not take the package in' };
    if ((m = /^\[Installer\]\[recovery\]\s*remove\s+(\S+)/.exec(t))) return { id: m[1], kind: 'dropped', code: null, meaning: 'the TV\'s app service dropped its record of the app at start-up' };
    if ((m = /^\[AppInfo\]\s*App\s+\[?([^\]\s]+)\]?\s+(?:is\s+)?(?:need\s+reset|reset)/.exec(t))) return { id: m[1], kind: 'hidden-reset', code: null, meaning: 'the TV has a record of the app and hides it since a Smart Hub reset' };
    if ((m = /^\[AppInfo\]\s*App\s+\[?([^\]\s]+)\]?\s+is\s+(?:not avaliable|unavaliable|unavailable)/.exec(t))) return { id: m[1], kind: 'hidden-drive', code: null, meaning: 'the TV has a record of the app and hides it because it does not see the USB drive the app is on' };
    if ((m = /^\[AppInfo\]\s*App\s*\[?([^\]\s]+?)\]?\.?\s+is\s+not\s+(?:found|installed)\.?$/.exec(t))) return { id: m[1], kind: 'no-record', code: null, meaning: 'the TV\'s app service has no record of the app' };
    return null;
}

// The last thing the log says about each app: { id: { at, kind, code, meaning } }. A 'start' does
// not replace an outcome that came after it in the file, and counts only when nothing follows it.
function lastByApp(lines) {
    var by = {};
    (lines || []).forEach(function (l) {
        var r = read(l);
        if (!r) return;
        by[r.id] = { at: l.at, kind: r.kind, code: r.code, meaning: r.meaning };
    });
    return by;
}

// Whether an app id from the log is the app the caller means: the same id, or the package it is in.
function about(logId, want) {
    var a = String(logId || ''), w = String(want || '');
    return !!w && (a === w || a.indexOf(w + '.') === 0 || w.indexOf(a + '.') === 0);
}

module.exports = { FOLDER: FOLDER, FILE: FILE, parse: parse, read: read, lastByApp: lastByApp, about: about };
