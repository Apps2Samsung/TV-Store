/* The second way to the package manager for an app the TV's app service has no record of (132):
 * sdbd's own app command service, appcmd:uninstall:<package id>. It is tried only when the first way
 * (0 appuninstall) left the app there, for each package id, and the package manager's own list
 * decides. Also: the client's appcmd() opens that service and no shell. Nothing here touches a TV. */
'use strict';
var tvapps = require('../tizen-app/service/tvapps.js');
var sdb = require('../tizen-app/service/sdb.js');
function fail(m) { console.error('FAIL: ' + m); process.exit(1); }
function eq(a, b, what) { if (JSON.stringify(a) !== JSON.stringify(b)) fail(what + ': ' + JSON.stringify(a) + ' is not ' + JSON.stringify(b)); }
var FAIL132 = 'app_id[A.b] uninstall failed[132]';
var opts = { everyMs: 0, looks: 2 };

// 1. The service string the client opens.
var opened = [];
var fake = { open: function (service, handlers, cb) { opened.push(service); handlers.onData(new Buffer('appcmd_exitcode:0')); handlers.onClose(null); } };
sdb.SdbClient.prototype.appcmd.call(fake, 'uninstall:Pkg0000001', function (err, out) {
    if (err) fail('appcmd: ' + err.message);
    eq(opened, ['appcmd:uninstall:Pkg0000001\u0000'], 'the service that is opened');
    if (out !== 'appcmd_exitcode:0') fail('the answer is handed on: ' + out);
    ways();
}, 1000);

function ways() {
    // 2. The first way leaves the app, the second removes it.
    var here = true, one = [], two = [];
    tvapps.removeUnlistedBoth(['A.b'], ['A.b', 'A'],
        function (id, done) { done(null, FAIL132); },
        function (pkg, done) { one.push(pkg); done(null, 'unknown command'); },
        function () { return here; },
        function (r) {
            eq(one, ['A.b', 'A'], 'the first way is tried for every package id first');
            eq(two, ['A.b'], 'the second way stops at the id that removed it');
            if (r.gone !== true) fail('gone by the second way: ' + JSON.stringify(r));
            eq(r.pm2Asked, ['A.b'], 'the result says the second way was tried');
            if (r.pmSaid !== 'appcmd_exitcode:0') fail('pmSaid is the last answer: ' + r.pmSaid);
            if (r.said !== FAIL132) fail('said stays the app service\'s answer');

            // 3. The first way removed it: the second is not tried.
            var t2 = 0;
            here = true;
            tvapps.removeUnlistedBoth(['A.b'], ['A'],
                function (id, done) { done(null, FAIL132); },
                function (pkg, done) { here = false; done(null, 'ok'); },
                function () { return here; },
                function (r2) {
                    if (r2.gone !== true || t2 || r2.pm2Asked) fail('the second way is not tried when the first removed the app: ' + JSON.stringify(r2));

                    // 4. 131: neither way.
                    tvapps.removeUnlistedBoth(['A.b'], ['A'],
                        function (id, done) { done(null, 'app_id[A.b] uninstall failed[131]'); },
                        function (pkg, done) { t2++; done(null, 'ok'); },
                        function () { return true; },
                        function (r3) {
                            if (t2 || r3.pmAsked || r3.pm2Asked) fail('131 reaches neither way');

                            // 5. Kept by both: still there, with the last answer.
                            tvapps.removeUnlistedBoth(['A.b'], ['A'],
                                function (id, done) { done(null, FAIL132); },
                                function (pkg, done) { done(null, 'no'); },
                                function () { return true; },
                                function (r4) {
                                    if (r4.gone !== false || r4.pmSaid !== 'still here') fail('kept by both ways: ' + JSON.stringify(r4));

                                    // 6. Unreadable after the first way: the second is not tried.
                                    var n = 0;
                                    tvapps.removeUnlistedBoth(['A.b'], ['A'],
                                        function (id, done) { done(null, FAIL132); },
                                        function (pkg, done) { n = 1; done(null, 'ok'); },
                                        function () { return n ? null : true; },
                                        function (r5) {
                                            if (r5.gone !== null || t2 || r5.pm2Asked) fail('a list that cannot be read stops it: ' + JSON.stringify(r5));
                                            console.log('PASS: appcmd:uninstall is the second way to the package manager, tried only when the first left the app');
                                        }, opts, function (pkg, done) { t2++; done(null, 'ok'); });
                                }, opts, function (pkg, done) { done(null, 'still here'); });
                        }, opts, function (pkg, done) { t2++; done(null, 'ok'); });
                }, opts, function (pkg, done) { t2++; done(null, 'ok'); });
        }, opts, function (pkg, done) { two.push(pkg); here = false; done(null, 'appcmd_exitcode:0'); });
}
