'use strict';
// Tizen rejects a package id that isn't exactly 10 alphanumerics with "[118, -4] Load archive info
// fail", before it even looks at the signature. The app and service ids must sit under that package.
var fs = require('fs'), path = require('path');
var xml = fs.readFileSync(path.join(__dirname, '../tizen-app/config.xml'), 'utf8');

function fail(m) { console.error('FAIL: ' + m); process.exit(1); }
function attr(tag, name) {
    var m = new RegExp('<' + tag + '\\b[^>]*\\s' + name + '="([^"]*)"').exec(xml);
    if (!m) fail('no ' + name + ' on <' + tag + '>');
    return m[1];
}

var pkg = attr('tizen:application', 'package');
if (!/^[0-9A-Za-z]{10}$/.test(pkg)) fail('package id "' + pkg + '" must be exactly 10 letters or digits');
var appId = attr('tizen:application', 'id');
if (appId.indexOf(pkg + '.') !== 0) fail('application id "' + appId + '" is not under package "' + pkg + '"');
var serviceId = attr('tizen:service', 'id');
if (serviceId.indexOf(pkg + '.') !== 0) fail('service id "' + serviceId + '" is not under package "' + pkg + '"');
// The TV starts the service when it starts (#158) and again when it dies (0.3.26).
if (attr('tizen:service', 'on-boot') !== 'true') fail('the service is not started with the TV (on-boot)');
if (attr('tizen:service', 'auto-restart') !== 'true') fail('the service is not started again when it dies (auto-restart)');
// The version the page shows and reports is the package's: 0.3.51 was bumped in config.xml only.
var shown = /var VERSION = '([^']+)'/.exec(fs.readFileSync(path.join(__dirname, '../tizen-app/js/app.js'), 'utf8'));
if (!shown || shown[1] !== attr('widget', 'version')) fail('app.js says version ' + (shown && shown[1]) + ', config.xml says ' + attr('widget', 'version'));
// And the version the service writes in the first line of its log.
var logged = /^var VERSION = '([^']+)';/m.exec(fs.readFileSync(path.join(__dirname, '../tizen-app/service/index.js'), 'utf8'));
if (!logged || logged[1] !== attr('widget', 'version')) fail('the service says version ' + (logged && logged[1]) + ', config.xml says ' + attr('widget', 'version'));

console.log('PASS');
console.log('  package    :', pkg);
console.log('  application:', appId);
console.log('  service    :', serviceId);
