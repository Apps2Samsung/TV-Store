/* The apps on this TV as the TV lists them, and its answer to a removal (#142). Pure, so
 * test/tvapps.test.js covers every reading. ES5 for the TV's Node 4.4.3.
 *
 * sdbd's `0 vd_applist` prints one block per app between rules of dashes, each line
 * `--------------<key>   =<value>-------------`: app_id (the Samsung store's number, empty for a
 * sideloaded app), app_title, app_version, install_date, app_tizen_id (what the TV calls the app:
 * `9Ur5IzDKqV.TizenYouTube`, or `org.tizen.netflix-app` for one that came with the TV), app_size
 * in bytes, and is_removable: 1 when the TV's own Apps menu offers Delete for it. Apps2Samsung
 * reads the same listing (TizenInstalledApps.cs).
 *
 * `0 vd_appuninstall <app_tizen_id>` removes one. Its answer has "fail" or "error" in it when the
 * TV did not; "failed[132]" means the app was not there. What counts in the end is the listing
 * read again: an app that is gone from it is removed, whatever the words were.
 */
'use strict';
var codes = require('./codes.js');

var FIELD = /^\s*-{3,}\s*([^\s=]+)\s*=\s*(.*?)\s*-{3,}\s*$/;
// An id as it goes into the command: sdbd splits the line on whitespace, so nothing else gets in.
var SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isRule(line) { return line.indexOf('=') < 0 && line.indexOf('----') >= 0 && line.replace(/-/g, '').trim() === ''; }

// -> [{ id, title, storeId, version, installed, size, removable }], one per app_tizen_id, in the
// TV's order. Lines that are not part of a block (the count, the timing) are skipped.
function parse(text) {
    var apps = [], seen = {}, cur = {};
    function flush() {
        var id = String(cur.app_tizen_id || '').trim();
        if (id && !seen.hasOwnProperty(id)) {
            seen[id] = true;
            var size = parseInt(cur.app_size, 10);
            apps.push({ id: id, title: cur.app_title || '', storeId: cur.app_id || '', version: cur.app_version || '', installed: cur.install_date || '',
                        size: size > 0 ? size : 0, removable: cur.is_removable === '1' });
        }
        cur = {};
    }
    String(text || '').replace(/\r/g, '').split('\n').forEach(function (line) {
        if (isRule(line)) return flush();
        var m = FIELD.exec(line);
        if (m) cur[m[1]] = m[2].trim();
    });
    flush();
    return apps;
}

// Whether the text is a listing at all: one that lists nothing still says "apps count: 0", which
// is an answer; a dead link or a verb the TV does not know is not.
function isListing(text) { return /apps count:\s*\d+/i.test(String(text || '')) || parse(text).length > 0; }

// Whether the app `id` is (part of) the package `pkg`: `AbCdEfGhIj.App` belongs to `AbCdEfGhIj`,
// and an app that came with the TV is its own package (`org.tizen.netflix-app`, which is no part
// of a package `org.tizen`: a package id that is a prefix has no dot in it).
function belongs(id, pkg) { return !!pkg && (id === pkg || (pkg.indexOf('.') < 0 && String(id).indexOf(pkg + '.') === 0)); }

// The app the page means: by the TV's own id, or by its package id.
function find(apps, want) {
    var i;
    for (i = 0; i < apps.length; i++) if (apps[i].id === want) return apps[i];
    for (i = 0; i < apps.length; i++) if (belongs(apps[i].id, want)) return apps[i];
    return null;
}

// The package an app is in, for what TV-Store remembers per package.
function packageOf(id) { var m = /^([A-Za-z0-9]{10})\.[^.]+$/.exec(id); return m ? m[1] : id; }

// What the TV answered to a removal -> { ok, gone, text }: gone when it says the app was not there.
function verdict(reply) {
    var text = String(reply || '').replace(/\s+/g, ' ').trim();
    if (/failed\s*\[\s*132\s*\]/i.test(text)) return { ok: true, gone: true, text: text };
    return { ok: !/fail|error/i.test(text), gone: false, text: text };
}

// Removing an app the TV's list does not have while its package manager does (a native app has been
// seen like that: it opens by id, and no list of the TV shows it). The listing cannot say whether it
// went, so the package manager is asked: has() is true, false, or null when it cannot be asked.
// ask(id, cb(err, out)) sends the removal for one id; the ids are tried in order until the app is
// gone. cb({ gone: true | false | null, said, asked }): said is the TV's last answer.
function removeUnlisted(ids, ask, has, cb, opts) {
    var every = opts && opts.everyMs >= 0 ? opts.everyMs : 1000, looks = (opts && opts.looks) || 6, said = '', asked = [];
    (function next(i) {
        if (i >= ids.length) return cb({ gone: false, said: said, asked: asked });
        asked.push(ids[i]);
        ask(ids[i], function (err, out) {
            said = err ? String(err.message || err) : verdict(out).text;
            var n = 0;
            (function look() {
                var h = has();
                if (h === false) return cb({ gone: true, said: said, asked: asked });
                if (h !== true) return cb({ gone: null, said: said, asked: asked });
                if (++n >= looks) return next(i + 1);
                setTimeout(look, every);
            })();
        });
    })(0);
}

// The package ids to hand the package manager for appId, most trusted first and each once: the one
// the package manager itself gives and the folder its shared path sits in
// (/opt/usr/apps/<package>/shared/). Only when neither is there, the one read off the app id: a
// native app's package id can be the whole app id (NuvioTV002.Nuvio lives in
// /opt/usr/apps/NuvioTV002.Nuvio/), and the id read off it (NuvioTV002) may then be another package.
function packageIds(appId, platformPkg, place) {
    var m = /\/apps\/([^\/]+)\/shared\/?$/.exec(String(place || ''));
    var sure = [String(platformPkg || ''), m ? m[1] : ''].filter(function (x, i, all) { return SAFE_ID.test(x) && all.indexOf(x) === i; });
    if (sure.length) return sure;
    var guess = packageOf(String(appId || ''));
    return SAFE_ID.test(guess) ? [guess] : [];
}

// removeUnlisted, and when the app service answers that it has no record of the app (132) the
// package manager is asked itself: askPm(pkg, cb(err, out)) for each of pkgs in order. sdbd has a verb
// for that, `0 appuninstall <package>`, which runs `pkgcmd -u -n <package>`: read in the sdbd plugin
// of a 2018 set (3.4.1) and of a 2020 set (3.8.0); the 2019 plugin read (3.7.1) lacks it. A 2018
// image's own policy gives the sdb shell the package manager's admin privilege. Not seen on a TV
// yet, so has() decides here too, never the words of the answer. Any other answer than 132 (131,
// the TV keeps the app; an answer nobody knows) is left as it is: the package manager is not asked
// behind the app service's back. cb gets removeUnlisted's result with pmAsked and pmSaid added when
// the package manager was asked; said stays the app service's answer.
//
// askPm2 (optional) is a second way to the package manager, tried for each of pkgs when the first
// left the app there: sdbd's own app command service, `appcmd:uninstall:<package>`, which runs
// `pkgcmd -u -q -n <package>`. Read in the sdbd (3.0.48) of a 2018, a 2019 and a 2020 image; the
// plugin of each leaves it to sdbd (it takes debugwebapp alone). It is the one way the 2019 image
// has. Not seen on a TV either. pm2Asked is set when it was tried, and pmSaid is then its answer.
function removeUnlistedBoth(ids, pkgs, ask, askPm, has, cb, opts, askPm2) {
    removeUnlisted(ids, ask, has, function (r) {
        var c = codes.parse(r.said);
        if (r.gone !== false || !pkgs || !pkgs.length || !c || c.verb !== 'uninstall' || c.service !== codes.NOT_INSTALLED) return cb(r);
        removeUnlisted(pkgs, askPm, has, function (r2) {
            var first = { gone: r2.gone, said: r.said, asked: r.asked, pmAsked: r2.asked, pmSaid: r2.said };
            if (r2.gone !== false || typeof askPm2 !== 'function') return cb(first);
            removeUnlisted(pkgs, askPm2, has, function (r3) {
                first.gone = r3.gone; first.pm2Asked = r3.asked; first.pmSaid = r3.said || r2.said;
                cb(first);
            }, opts);
        }, opts);
    }, opts);
}

// Why the TV kept an app its list does not have, from the code in its answer; '' when the answer
// names none that is known. A TV's firmware (codes.js) says what the two codes of an uninstall mean:
// 132 is an app the app service has no record of, so its uninstall has nothing to act on, and the
// same firmware has no call that hands such an app to the app service: an install through it is the
// one thing that writes the record. 131 is an app the TV does not let go.
function keptWhy(said) {
    var c = codes.parse(said);
    if (!c || c.verb !== 'uninstall') return '';
    if (c.service === codes.NOT_INSTALLED)
        return 'Code 132 means the TV\'s app service has no record of this app, so its uninstall has nothing to remove: only the package manager knows the app. '
             + 'Install the same app again, from TV-Store or Apps2Samsung and with the same certificate: an install goes through the app service, which writes the record, '
             + 'so the app shows up in the TV\'s list again and can be removed like any other.';
    if (c.service === codes.NOT_REMOVABLE) return 'Code 131 means the TV does not allow this app to be removed.';
    return '';
}

module.exports = { keptWhy: keptWhy, removeUnlisted: removeUnlisted, removeUnlistedBoth: removeUnlistedBoth, packageIds: packageIds, parse: parse, isListing: isListing, belongs: belongs, find: find, packageOf: packageOf, verdict: verdict, SAFE_ID: SAFE_ID };
