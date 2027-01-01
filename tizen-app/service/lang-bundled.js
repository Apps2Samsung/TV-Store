/* The language files as they were when this TV-Store was built: { code: the file's JSON }.
 *
 * Here, in the source tree, they are read from lang/ in the repository, which is what the tests
 * run against. In the .wgt the service is one bundled file with no folder to read from, so
 * scripts/bundle-service.js puts the files themselves in the place of this module.
 */
'use strict';
var fs = require('fs'), path = require('path');

var out = {};
try {
    var dir = path.join(__dirname, '..', '..', 'lang');
    fs.readdirSync(dir).forEach(function (f) {
        var m = /^([a-z]{2,3})\.json$/.exec(f);
        if (!m) return;
        try { out[m[1]] = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) {}
    });
} catch (e) {}

module.exports = out;
