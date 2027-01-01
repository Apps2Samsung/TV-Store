/* Removing an app the TV's app service has no record of (uninstall failed[132]) through the package
 * manager itself: tvapps.packageIds picks the package ids to try, tvapps.removeUnlistedBoth asks the
 * app service first and the package manager only on 132, and the package manager's own list decides.
 * Three apps on a tester's 2018 set answered 132 to every uninstall. Nothing here touches a real TV. */
'use strict';
var tvapps = require('../tizen-app/service/tvapps.js');
function fail(m) { console.error('FAIL: ' + m); process.exit(1); }
function eq(a, b, what) { if (JSON.stringify(a) !== JSON.stringify(b)) fail(what + ': ' + JSON.stringify(a) + ' is not ' + JSON.stringify(b)); }

// 1. The package ids, most trusted first, each once, unsafe ones left out.
eq(tvapps.packageIds('NuvioTV002.Nuvio', '', '/opt/usr/apps/NuvioTV002.Nuvio/shared/'), ['NuvioTV002.Nuvio'], 'a native app whose package id is its whole app id: the id read off it is not tried');
eq(tvapps.packageIds('BtrOrigin1.StremioOrigin', 'BtrOrigin1', '/opt/usr/apps/BtrOrigin1/shared/'), ['BtrOrigin1'], 'all three agree');
eq(tvapps.packageIds('BtrOrigin1.StremioOrigin', '', ''), ['BtrOrigin1'], 'only the app id to go by');
eq(tvapps.packageIds('io.github.viren070.aiostreams', 'io.github.viren070.aiostreams', '/opt/usr/apps/io.github.viren070.aiostreams/shared'), ['io.github.viren070.aiostreams'], 'a dotted package id');
eq(tvapps.packageIds('Abcdefghij.App', 'x; reboot', '/opt/usr/apps/a b/shared/'), ['Abcdefghij'], 'ids that are not plain are left out');
eq(tvapps.packageIds('Abcdefghij.App', '', '/opt/usr/apps/Other00001/shared/'), ['Other00001'], 'the folder wins over the id read off the app id');
eq(tvapps.packageIds('', '', ''), [], 'nothing to go by');

var FAIL132 = 'uninstall X app_id[X] uninstall start app_id[X] uninstall failed[132] spend time for wascmd is [26]ms cmd_ret:0';
var opts = { everyMs: 0, looks: 2 };

// 2. 132 from the app service: the package manager is asked, and the app going from its list is a removal.
var there = true, svc = [], pm = [];
tvapps.removeUnlistedBoth(['Pkg0000001.App', 'Pkg0000001'], ['Pkg0000001'],
    function (id, done) { svc.push(id); done(null, FAIL132); },
    function (pkg, done) { pm.push(pkg); there = false; done(null, '__return_cb req_id[1] pkg_type[tpk] pkgid[Pkg0000001] key[end] val[ok]'); },
    function () { return there; },
    function (r) {
        eq(svc, ['Pkg0000001.App', 'Pkg0000001'], 'the app service is asked for every id first');
        eq(pm, ['Pkg0000001'], 'then the package manager, by package id');
        if (r.gone !== true) fail('gone once the package manager drops it: ' + JSON.stringify(r));
        eq(r.pmAsked, ['Pkg0000001'], 'the result says the package manager was asked');
        if (r.said.indexOf('failed[132]') < 0) fail('said stays the app service\'s answer: ' + r.said);

        // 3. 132, and the package manager keeps the app (a TV without the verb): still there, with both answers.
        var pm2 = [];
        tvapps.removeUnlistedBoth(['A.b'], ['A.b', 'A'],
            function (id, done) { done(null, FAIL132); },
            function (pkg, done) { pm2.push(pkg); done(null, 'unknown command appuninstall'); },
            function () { return true; },
            function (r2) {
                if (r2.gone !== false) fail('kept: ' + JSON.stringify(r2));
                eq(pm2, ['A.b', 'A'], 'every package id is tried');
                if (r2.pmSaid !== 'unknown command appuninstall') fail('the package manager\'s answer is kept: ' + r2.pmSaid);
                if (!tvapps.keptWhy(r2.said)) fail('the reason is still read off the app service\'s answer');

                // 4. 131 (the TV keeps the app) and an answer nobody knows: the package manager is not asked.
                var pm3 = 0;
                tvapps.removeUnlistedBoth(['A.b'], ['A'],
                    function (id, done) { done(null, 'app_id[A.b] uninstall failed[131]'); },
                    function (pkg, done) { pm3++; done(null, 'ok'); },
                    function () { return true; },
                    function (r3) {
                        if (pm3 || r3.pmAsked) fail('131 must not reach the package manager');
                        tvapps.removeUnlistedBoth(['A.b'], ['A'],
                            function (id, done) { done(null, 'can not uninstall app'); },
                            function (pkg, done) { pm3++; done(null, 'ok'); },
                            function () { return true; },
                            function (r4) {
                                if (pm3 || r4.pmAsked) fail('an unknown answer must not reach the package manager');

                                // 5. Gone by the app service itself: the package manager is not asked.
                                var gone = false;
                                tvapps.removeUnlistedBoth(['A.b'], ['A'],
                                    function (id, done) { gone = true; done(null, 'uninstall completed'); },
                                    function (pkg, done) { pm3++; done(null, 'ok'); },
                                    function () { return !gone; },
                                    function (r5) {
                                        if (r5.gone !== true || pm3) fail('removed by the app service: ' + JSON.stringify(r5) + ' ' + pm3);

                                        // 6. 132 with no package id to try: as before.
                                        tvapps.removeUnlistedBoth(['A.b'], [],
                                            function (id, done) { done(null, FAIL132); },
                                            function (pkg, done) { pm3++; done(null, 'ok'); },
                                            function () { return true; },
                                            function (r6) {
                                                if (r6.gone !== false || pm3 || r6.pmAsked) fail('nothing to ask the package manager for: ' + JSON.stringify(r6));

                                                // 7. The package manager cannot be read back after it was asked: not called gone.
                                                var n = 0;
                                                tvapps.removeUnlistedBoth(['A.b'], ['A'],
                                                    function (id, done) { done(null, FAIL132); },
                                                    function (pkg, done) { n = 1; done(null, 'ok'); },
                                                    function () { return n ? null : true; },
                                                    function (r7) {
                                                        if (r7.gone !== null) fail('unreadable after the package manager: ' + JSON.stringify(r7));
                                                        console.log('PASS: 132 goes on to the package manager by package id, anything else does not, and its own list decides');
                                                    }, opts);
                                            }, opts);
                                    }, opts);
                            }, opts);
                    }, opts);
            }, opts);
    }, opts);
