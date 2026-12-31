/* What the TV's install refusal means, and what TV-Store can do about it (#44). Pure, so
 * test/refusal.test.js covers every reading. ES5 for the TV's Node 4.4.3.
 *
 * sdbd answers "install failed[<code>]" and, on sets newer than Tizen 4, ", reason: <text>"; a 2018
 * set prints the code as six digits (118012 = [118, -12]) and no reason.
 *   [118, -12]  the certificate check: with "same id and different certificate" (or, without a
 *               reason, when the page says the package is on the TV) the app was installed with
 *               another author certificate (from a phone or PC, or one since renewed), and the TV
 *               only updates an app with the certificate it came with: the service tries the other
 *               profiles it holds, then offers to remove that copy (CERT_MISMATCH). Otherwise the
 *               TV rejects the certificate itself: a set without internet during the install (it
 *               verifies online), a clock that is off, or a certificate past its dates (CERT_REJECTED).
 *   [118, -11]  "Author certificate not match": the same mismatch as a 2022 Tizen 6.5 set words it
 *               (#45, Moonfin installed from a PC).
 *   [118, -19]  the installer's "parsing error" on the manifest: in practice a package that asks for
 *               a newer Tizen than the set runs (#44); [118, -4] is the newer sets' spelling of that,
 *               next to "load archive info fail" for a bad package id.
 *   [116]       "download failed[116]", before "install start" is followed by anything else: the
 *               installer could not take the package in, which is a TV without room for it (#129).
 *               Another certificate does not help, so nothing is retried (NO_SPACE). A TV's firmware
 *               agrees: 116 is what the app service answers when its disk space check fails (a .wgt
 *               needs twice its size free, a .tpk its size plus its unpacked size).
 *   [118, -3]   the package installer's own "Out of disc space": room ran out while unpacking (NO_SPACE).
 *   the rest    codes.js names every code a TV's firmware has, so a refusal without a reading of its
 *               own still says what the TV meant (INSTALL_FAILED).
 */
'use strict';
var codes = require('./codes.js');

// "4.0" out of what the page reports for this TV, '' when it reported nothing usable.
function tizenVersionOf(entry) { var m = /^\s*(\d+(?:\.\d+)?)/.exec(String((entry && entry.tizen) || '')); return m ? m[1] : ''; }

function appName(entry) { return (entry && (entry.name || (entry.file && String(entry.file).replace(/\.(wgt|tpk)$/i, '')))) || 'This app'; }

// The installer's failure line in a reply, for either stage: [1] the code, [2] the reason when the
// set gives one. No g flag, so exec and test keep no state between replies.
var FAILED = /(?:install|download) failed\[([^\]]*)\](?:,\s*reason:\s*([^\n]*))?/i;

// -> { code, message }. code is CERT_MISMATCH, CERT_REJECTED, NO_SPACE or INSTALL_FAILED.
function refusal(code, reason, entry) {
    entry = entry || {};
    var c = String(code || '').replace(/\s/g, ''), why = String(reason || '').trim();
    var m = 'The TV refused the package [' + code + ']' + (why ? ': ' + why : '');
    var tv = tizenVersionOf(entry), req = entry.requiredVersion || '';
    if ((/^116(,|$)/.test(c) || /^(118,-3|118003)$/.test(c)) && entry.installPath)
        return { code: 'NO_SPACE', message: 'The TV could not take the package in [' + code + ']' + (why ? ': ' + why : '') + ', so ' + appName(entry) + ' was not installed' + (entry.installed ? ' and the copy on this TV is unchanged' : '') + '. This is what a TV answers when there is no room where the app was to go, and that was the USB drive: the TV wants about twice the size of the package free there, and more for a .tpk. Free some room on the drive or use a bigger one, and try again.' };
    if (/^116(,|$)/.test(c) || /^(118,-3|118003)$/.test(c))
        return { code: 'NO_SPACE', message: 'The TV could not take the package in [' + code + ']' + (why ? ': ' + why : '') + ', so ' + appName(entry) + ' was not installed' + (entry.installed ? ' and the copy on this TV is unchanged' : '') + '. This is what a TV answers when its storage is full: remove an app or two you do not use (Apps, Settings on the TV), restart the TV and try again.' };
    if (/^(118,-19|118019|118,-4|118004)$/.test(c)) {
        if (req) return { code: 'INSTALL_FAILED', message: m + '. It asks for Tizen ' + req + ' or newer' + (tv ? ', and this TV runs Tizen ' + tv : '') + '.' };
        return { code: 'INSTALL_FAILED', message: m + '. The TV could not read the package, which usually means it asks for a newer Tizen than this set runs.' };
    }
    if (/^(118,-12|118012|118,-11|118011)$/.test(c)) {
        if (/same id and different certificate|author certificate not match/i.test(why) || (!why && entry.installed))
            return { code: 'CERT_MISMATCH', message: appName(entry) + ' is already on this TV, signed with another certificate: it was installed from a phone or PC, or with a certificate that has since been renewed. The TV only updates an app with the certificate it came with.' };
        if (/not yet valid|not valid yet/i.test(why))
            return { code: 'CERT_REJECTED', message: m + '. The TV says the certificate is not valid yet, so its clock is behind: set the TV’s date and time (Settings, General, System Manager, Time) or wait a few minutes, then try again.' };
        if (/expired/i.test(why))
            return { code: 'CERT_REJECTED', message: m + '. The TV says the certificate has expired: either its clock is ahead, or the certificate is past its end date and the phone or PC has to arm this TV again.' };
        return { code: 'CERT_REJECTED', message: m + '. The TV rejected the signing certificate. Make sure the TV has internet during the install (it checks the certificate online) and that its date and time are right, then try again; if it keeps failing, arm this TV again from Apps2Samsung.' };
    }
    var means = codes.explain(code, why);
    return { code: 'INSTALL_FAILED', message: m + (means ? '. ' + means : '') };
}

// A full disk in plain words (#195): Node's own "ENOSPC: no space left on device, write" (the download
// or the signed copy did not fit) and sdbd's "sync FAIL: No space left on device" (the push to the
// staging folder did not fit) say nothing a person at the TV can act on. -> { code: 'NO_SPACE', message },
// or null when err is about something else. o: { name, onUsb (the work files were on a USB drive),
// driveOffered (the USB experiment is on and a drive is in, so the picker is a way out) }.
function space(err, o) {
    o = o || {};
    if (!err || err.code === 'NO_SPACE') return null;
    var m = String(err.message || err);
    if (err.code !== 'ENOSPC' && !/ENOSPC|no space left on device/i.test(m)) return null;
    var onUsb = !!o.onUsb && err.code === 'ENOSPC', name = o.name || 'the app';
    // The drive was picked, the TV's installer did not put the app on it, and the try on the TV's own
    // storage found it full: telling the person to pick the drive would send them round again.
    if (o.driveFailed && !onUsb) return { code: 'NO_SPACE', message: 'The TV\'s installer did not put ' + name + ' on the USB drive, and the TV\'s own storage is full, so it was not installed (' + m + '). '
        + 'Remove an app or two you do not use (Apps, Settings on the TV), restart the TV and try again.' };
    return { code: 'NO_SPACE', message: (onUsb ? 'The USB drive or the TV\'s own storage is full' : 'The TV\'s own storage is full') + ', so there was no room for the package and ' + name + ' was not installed (' + m + '). '
        + (onUsb ? 'Free some room on the drive, or remove an app or two you do not use (Apps, Settings on the TV), and try again.'
                 : 'Remove an app or two you do not use (Apps, Settings on the TV), restart the TV and try again.'
                   + (o.driveOffered ? ' Or pick the USB drive under "Where to install" on the app\'s page: the download then goes on the drive too.' : '')) };
}

module.exports = { refusal: refusal, space: space, tizenVersionOf: tizenVersionOf, FAILED: FAILED };
