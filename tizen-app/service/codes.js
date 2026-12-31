/* What the numbers in the TV's "install failed[118, -20]" and "uninstall failed[132]" mean, read from a
 * TV's firmware (T-KTSU2UABC, a 2020 set) instead of collected one report at a time. Pure, so
 * test/codes.test.js covers every reading. ES5 for the TV's Node 4.4.3.
 *
 * The first number is the app service's (org.tizen.webappservice): its checks before the package
 * installer runs, and 118 for "the package installer refused". The second number is then the
 * installer's own code, the table behind pkgmgr_installer_error_to_string in libpkgmgr_installer.so.
 * The codes TV-Store already went by agree with it: -12 "Check certificate error", -11 "Author
 * certificate not match", -4 "Operation not allowed", -19 "Parsing error", 116 no room.
 * A 2018 set prints both numbers as six digits (118012 = [118, -12]) and no reason.
 */
'use strict';

var INSTALLER = {
    '-26': 'Global symlink error', '-25': 'Grant permission error', '-24': 'Image error', '-23': 'Unzip error',
    '-22': 'Security error', '-21': 'Register application error', '-20': 'Privilege error', '-19': 'Parsing error',
    '-18': 'Recovery error', '-17': 'Delta patch error', '-16': 'Application directory error', '-15': 'Configuration error',
    '-14': 'Signature error', '-13': 'Signature invalid', '-12': 'Check certificate error', '-11': 'Author certificate not match',
    '-10': 'Author certificate not found', '-9': 'Icon error', '-8': 'Icon not found', '-7': 'Manifest error',
    '-6': 'Manifest not found', '-5': 'Package not found', '-4': 'Operation not allowed', '-3': 'Out of disc space',
    '-2': 'Invalid argument', '-1': 'General error'
};

var SERVICE = {
    '16': 'the TV\'s app service could not find or read the package file',
    '110': 'this TV\'s app service does not install this kind of package',
    '111': 'the TV does not allow this app on a USB drive',
    '112': 'the TV does not accept that USB folder',
    '116': 'not enough free space for the package',
    '117': 'the TV already has this version',
    '119': 'the package file has no extension',
    '131': 'the TV does not allow this app to be removed',
    '132': 'the TV\'s app service has no record of this app'
};

// What a person can do about an installer code that has no handling of its own in refusal.js.
var HINT = {
    '-20': 'The package asks for a privilege this certificate may not use, which usually means it needs a Partner certificate.',
    '-14': 'The package\'s signature did not verify on the TV.',
    '-13': 'The package\'s signature did not verify on the TV.',
    '-23': 'The TV could not unpack the file; the download may be damaged, so try again.',
    '-7': 'The TV could not use the package\'s manifest.',
    '-6': 'The TV could not use the package\'s manifest.',
    '-9': 'The package names an icon the TV could not use.',
    '-8': 'The package names an icon the TV could not use.'
};

// "118, -12", "118,-12", "118012" or "132" (what stands between the brackets) -> { service, installer }:
// installer is null when the TV gave one number. null for something that is no number at all.
function split(code) {
    var c = String(code === undefined || code === null ? '' : code).replace(/\s/g, '');
    var two = /^(-?\d+),(-?\d+)$/.exec(c);
    if (two) return { service: parseInt(two[1], 10), installer: parseInt(two[2], 10) };
    if (!/^-?\d+$/.test(c)) return null;
    var n = parseInt(c, 10);
    if (c.length === 6 && n > 0) return { service: Math.floor(n / 1000), installer: -(n % 1000) };
    return { service: n, installer: null };
}

// The first failure line in a reply -> { verb, service, installer, reason }, or null.
var LINE = /\b(install|download|uninstall|launch)\s+failed\s*\[([^\]]*)\](?:\s*,\s*reason:\s*([^\r\n]*))?/i;
function parse(text) {
    var m = LINE.exec(String(text || ''));
    if (!m) return null;
    var s = split(m[2]);
    if (!s) return null;
    return { verb: m[1].toLowerCase(), service: s.service, installer: s.installer, reason: String(m[3] || '').trim() };
}

function installerName(n) { return INSTALLER.hasOwnProperty(String(n)) ? INSTALLER[String(n)] : ''; }
function serviceMeaning(n) { return SERVICE.hasOwnProperty(String(n)) ? SERVICE[String(n)] : ''; }

// The code in words, for a message that would otherwise carry the bare numbers: '' when the code is
// not known, or when the TV printed that name itself and there is nothing to add.
function explain(code, reason) {
    var s = split(code);
    if (!s) return '';
    if (s.service === 118) {
        if (s.installer === null) return '';
        var name = installerName(s.installer), hint = HINT[String(s.installer)] || '';
        if (!name) return '';
        if (reason && String(reason).toLowerCase().indexOf(name.toLowerCase()) >= 0) return hint;
        return 'The TV\'s package installer calls this "' + name + '".' + (hint ? ' ' + hint : '');
    }
    var meaning = serviceMeaning(s.service);
    return meaning ? 'That code means ' + meaning + '.' : '';
}

module.exports = { split: split, parse: parse, installerName: installerName, serviceMeaning: serviceMeaning, explain: explain,
                   NOT_INSTALLED: 132, NOT_REMOVABLE: 131, NO_ROOM: 116, INSTALLER_REFUSED: 118, OUT_OF_SPACE: -3 };
