/* waslog.js: the TV's own install log, as its app service copies it to a drive with a Log folder. */
'use strict';
var w = require('../tizen-app/service/waslog.js');
function fail(m) { console.error('FAIL: ' + m); process.exit(1); }
function same(got, want, what) { if (JSON.stringify(got) !== JSON.stringify(want)) fail(what + ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want)); }

var text = [
    '2026-12-31T02:01:10:>[Installer][start] install A2STVStore.Store',
    '2026-12-31T02:01:15:>[Installer][end]A2STVStore.Store install error[118]',
    '2026-12-31T02:02:00:>[AppInfo] App StremioOrg.Origin is not avaliable',
    '2026-12-31T02:02:01:>[AppInfo] App NuvioNat01.Legacy need reset',
    '2026-12-31T02:02:02:>[AppInfo]App BetterStr1.Origin is not found',
    '2026-12-31T02:03:00:>[Installer][start] install AbCdEfGhIj.App',
    '2026-12-31T02:03:09:>[Installer][end]AbCdEfGhIj.App install success',
    '2026-12-31T02:04:00:>[Installer][end]Zz11223344.Big pre-check error',
    '2026-12-31T02:05:00:>[Installer][start] uninstall Gone000001.App',
    '2026-12-31T02:05:02:>[Installer][end]Gone000001.App uninstall error[131]',
    '2026-12-31T02:06:00:>[Manual][x][1]Success',
    'not a log line',
    ''
].join('\r\n');

var lines = w.parse(text);
if (lines.length !== 10) fail('ten lines about installs and records, the rest left out: ' + lines.length);
same(lines[0], { at: '2026-12-31T02:01:10', text: '[Installer][start] install A2STVStore.Store' }, 'a line keeps its time and its words');

var by = w.lastByApp(lines);
if (by['A2STVStore.Store'].kind !== 'failed' || by['A2STVStore.Store'].code !== 118 || by['A2STVStore.Store'].meaning.indexOf('the package installer refused it') < 0) fail('a failed install with its code: ' + JSON.stringify(by['A2STVStore.Store']));
if (by['StremioOrg.Origin'].kind !== 'hidden-drive' || by['StremioOrg.Origin'].meaning.indexOf('does not see the USB drive') < 0) fail('an app hidden with its drive: ' + JSON.stringify(by['StremioOrg.Origin']));
if (by['NuvioNat01.Legacy'].kind !== 'hidden-reset') fail('an app hidden since a reset: ' + JSON.stringify(by['NuvioNat01.Legacy']));
if (by['BetterStr1.Origin'].kind !== 'no-record') fail('an app without a record: ' + JSON.stringify(by['BetterStr1.Origin']));
if (by['AbCdEfGhIj.App'].kind !== 'ok') fail('the outcome replaces the start: ' + JSON.stringify(by['AbCdEfGhIj.App']));
if (by['Zz11223344.Big'].kind !== 'failed' || by['Zz11223344.Big'].code !== null) fail('a pre-check error: ' + JSON.stringify(by['Zz11223344.Big']));
if (by['Gone000001.App'].code !== 131 || by['Gone000001.App'].meaning.indexOf('does not allow this app to be removed') < 0) fail('an uninstall error with its meaning: ' + JSON.stringify(by['Gone000001.App']));

if (w.read('[Installer][start] install X.Y').kind !== 'start') fail('a start');
if (w.read('[Installer][recovery] remove X.Y').kind !== 'dropped') fail('a record dropped at start-up');
if (w.read('[Installer]Activated apps number[2] in USB[/opt/media/USBDriveA1]') !== null) fail('a line about no single app');
if (!w.about('A2STVStore.Store', 'A2STVStore') || !w.about('A2STVStore', 'A2STVStore.Store') || !w.about('a.b', 'a.b') || w.about('A2STVStoreX.Store', 'A2STVStore') || w.about('x', '')) fail('an id is matched by itself or by its package');
if (!w.FILE.test('was_0.log') || !w.FILE.test('was_12.log') || w.FILE.test('was_0.log.bak') || w.FILE.test('other.log')) fail('the log files are was_<n>.log');
if (w.parse('').length !== 0 || w.parse(null).length !== 0) fail('nothing in, nothing out');
console.log('PASS: the TV\'s own install log reads as started, finished, failed with its code, hidden with its drive or since a reset, or no record');
