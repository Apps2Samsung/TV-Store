/* codes.js: the numbers in the TV's failure lines, in every spelling, and the names a TV's firmware
 * gives them. */
'use strict';
var c = require('../tizen-app/service/codes.js');
function fail(m) { console.error('FAIL: ' + m); process.exit(1); }
function same(got, want, what) { if (JSON.stringify(got) !== JSON.stringify(want)) fail(what + ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want)); }

same(c.split('118, -12'), { service: 118, installer: -12 }, 'two numbers');
same(c.split('118,-12'), { service: 118, installer: -12 }, 'two numbers, no space');
same(c.split('118012'), { service: 118, installer: -12 }, 'six digits of a 2018 set');
same(c.split('132'), { service: 132, installer: null }, 'one number');
same(c.split('118'), { service: 118, installer: null }, 'a bare 118');
same(c.split('abc'), null, 'no number');
same(c.split(''), null, 'nothing');

same(c.parse('app_id[x] install failed[118, -12], reason: Check certificate error : :x:<-2>\nspend time'), { verb: 'install', service: 118, installer: -12, reason: 'Check certificate error : :x:<-2>' }, 'an install line with a reason');
same(c.parse('app_id[x] uninstall start\napp_id[x] uninstall failed[132]'), { verb: 'uninstall', service: 132, installer: null, reason: '' }, 'an uninstall line');
same(c.parse('app_id[x] download failed[116]'), { verb: 'download', service: 116, installer: null, reason: '' }, 'a download line');
same(c.parse('install completed'), null, 'no failure line');

// The names TV-Store already went by, as the firmware's table has them, and the ends of the table.
var names = { '-12': 'Check certificate error', '-11': 'Author certificate not match', '-4': 'Operation not allowed', '-19': 'Parsing error',
              '-22': 'Security error', '-20': 'Privilege error', '-3': 'Out of disc space', '-26': 'Global symlink error', '-1': 'General error' };
Object.keys(names).forEach(function (k) { if (c.installerName(parseInt(k, 10)) !== names[k]) fail('installer ' + k + ': ' + c.installerName(parseInt(k, 10))); });
if (c.installerName(0) !== '' || c.installerName(-27) !== '' || c.installerName('toString') !== '') fail('a code outside the table has no name');
if (c.serviceMeaning('constructor') !== '' || c.serviceMeaning(7) !== '') fail('a service code outside the table has no meaning');

if (c.explain('118021', '') !== 'The TV\'s package installer calls this "Register application error".') fail('a bare installer code gets its name: ' + c.explain('118021', ''));
if (c.explain('118, -21', 'Register application error : x') !== '') fail('a name the TV printed is not repeated');
if (c.explain('118, -20', 'Privilege error : x').indexOf('Partner certificate') < 0) fail('a printed name still gets its hint');
if (c.explain('132', '') !== 'That code means the TV\'s app service has no record of this app.') fail('132 in words: ' + c.explain('132', ''));
if (c.explain('131', '').indexOf('does not allow this app to be removed') < 0) fail('131 in words');
if (c.explain('118', '') !== '' || c.explain('999', '') !== '' || c.explain('118, -99', '') !== '' || c.explain('x', '') !== '') fail('nothing known, nothing said');
console.log('PASS: failure codes parse in every spelling and carry the names a TV\'s firmware gives them');
