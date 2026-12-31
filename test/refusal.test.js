/* refusal.js turns the TV's "install failed[code], reason" into what the install screen says and
 * offers: another certificate on the installed copy (CERT_MISMATCH, removable), the certificate
 * itself rejected (CERT_REJECTED), a package that asks for a newer Tizen (#44, #47). */
'use strict';
var r = require('../tizen-app/service/refusal.js');
function fail(m) { console.error('FAIL: ' + m); process.exit(1); }
function check(code, reason, entry, wantCode, wantText) {
    var got = r.refusal(code, reason, entry);
    if (got.code !== wantCode) fail('[' + code + '] ' + JSON.stringify(reason) + ' ' + JSON.stringify(entry) + ': code ' + got.code + ', want ' + wantCode);
    if (wantText && got.message.indexOf(wantText) < 0) fail('[' + code + ']: message "' + got.message + '" lacks "' + wantText + '"');
}
// A newer set names the installed copy; a 2018 set gives six digits and no reason, so the page's
// word that the package is on the TV decides (#44, HackTV).
check('118, -12', 'Check certificate error : :Package with the same id and different certificate has been already installed.:<-12>', { name: 'HackTV' }, 'CERT_MISMATCH', 'HackTV is already on this TV');
check('118012', '', { file: 'HackTV.wgt', installed: true }, 'CERT_MISMATCH', 'HackTV is already on this TV');
check('118012', '', { file: 'HackTV.wgt', installed: false }, 'CERT_REJECTED', 'internet during the install');
// A 2022 Tizen 6.5 set words the mismatch as [118, -11] (#45, Moonfin from a PC).
check('118, -11', 'Author certificate not match :', { name: 'Moonfin', installed: true }, 'CERT_MISMATCH', 'Moonfin is already on this TV');
check('118011', '', { file: 'Moonfin.wgt', installed: true }, 'CERT_MISMATCH', 'Moonfin is already on this TV');
check('118, -12', 'Check certificate error : :Invalid format of certificate in signature.:<-2>', { installed: true }, 'CERT_REJECTED', 'internet during the install');
check('118, -12', 'Check certificate error : :Certificate in signature is not valid yet.:<-7>', { installed: true }, 'CERT_REJECTED', 'clock is behind');
check('118, -12', 'certificate has expired', {}, 'CERT_REJECTED', 'expired');
// The Tizen version the package asks for (#47).
check('118019', '', { requiredVersion: '6.0', tizen: '4.0' }, 'INSTALL_FAILED', 'asks for Tizen 6.0 or newer, and this TV runs Tizen 4.0');
check('118, -19', 'Parsing error', { requiredVersion: '6.0' }, 'INSTALL_FAILED', 'asks for Tizen 6.0 or newer.');
check('118, -4', 'Operation not allowed', {}, 'INSTALL_FAILED', 'could not read the package');
// Anything else is passed on as the TV said it.
check('118, -22', 'Security error : :Invalid function parameter was given:<2>', { installed: true }, 'INSTALL_FAILED', 'The TV refused the package [118, -22]: Security error');
// "download failed[116]": the TV has no room for the package (#129).
check('116', '', { name: 'Moonfin', installed: true }, 'NO_SPACE', 'Moonfin was not installed and the copy on this TV is unchanged');
check('116', '', { file: 'Moonfin.wgt' }, 'NO_SPACE', 'storage is full');
var dl = r.FAILED.exec(' install MoonfinApp.moonfin package_path /x app_id[MoonfinApp.moonfin] install start app_id[MoonfinApp.moonfin] download failed[116] spend');
if (!dl || dl[1] !== '116' || dl[2]) fail('FAILED: "download failed[116]" is a failure with code 116 and no reason');
var inst = r.FAILED.exec('app_id[X] install failed[118, -12], reason: Check certificate error : :x:<-12>\n');
if (!inst || inst[1] !== '118, -12' || inst[2].indexOf('Check certificate error') !== 0) fail('FAILED: "install failed[118, -12], reason" keeps its code and reason');
if (r.FAILED.test('install X installing[100] app_id[X] install completed\n')) fail('FAILED: "install completed" is no failure');
if (r.tizenVersionOf({ tizen: '6.5.0' }) !== '6.5' || r.tizenVersionOf({ tizen: 'x' }) !== '' || r.tizenVersionOf(null) !== '') fail('tizenVersionOf');
// A full disk, in Node's words and in sdbd's (#195).
function enospc() { var e = new Error('ENOSPC: no space left on device, write'); e.code = 'ENOSPC'; return e; }
var sp = r.space(enospc(), { name: 'Nuvio' });
if (!sp || sp.code !== 'NO_SPACE' || sp.message.indexOf('The TV\'s own storage is full') !== 0 || sp.message.indexOf('Nuvio was not installed') < 0 || sp.message.indexOf('Where to install') >= 0) fail('space: a full TV: ' + JSON.stringify(sp));
sp = r.space(new Error('sync FAIL: No space left on device'), { name: 'Nuvio', driveOffered: true });
if (!sp || sp.message.indexOf('The TV\'s own storage is full') !== 0 || sp.message.indexOf('pick the USB drive under "Where to install"') < 0) fail('space: a full staging folder with a drive in: ' + JSON.stringify(sp));
sp = r.space(enospc(), { name: 'Nuvio', onUsb: true });
if (!sp || sp.message.indexOf('The USB drive or the TV\'s own storage is full') !== 0) fail('space: work files on the drive: ' + JSON.stringify(sp));
sp = r.space(new Error('sync FAIL: No space left on device'), { name: 'Nuvio', driveOffered: true, driveFailed: true });
if (!sp || sp.message.indexOf('The TV\'s installer did not put Nuvio on the USB drive, and the TV\'s own storage is full') !== 0 || sp.message.indexOf('Where to install') >= 0) fail('space: the drive was tried first: ' + JSON.stringify(sp));
if (r.space(new Error('socket hang up'), {}) !== null || r.space(null) !== null) fail('space: another error is left alone');
// Codes without a reading of their own get the name a TV's firmware gives them (codes.js).
check('118020', '', { name: 'Tailscale' }, 'INSTALL_FAILED', 'calls this "Privilege error". The package asks for a privilege this certificate may not use');
check('118, -20', 'Privilege error : http://developer.samsung.com/privilege/x', {}, 'INSTALL_FAILED', 'Privilege error : http://developer.samsung.com/privilege/x. The package asks for a privilege');
check('118, -21', 'Register application error : x', {}, 'INSTALL_FAILED', 'Register application error : x');
check('110', '', {}, 'INSTALL_FAILED', 'does not install this kind of package');
check('112', '', {}, 'INSTALL_FAILED', 'does not accept that USB folder');
check('999', '', {}, 'INSTALL_FAILED', 'The TV refused the package [999]');
// The installer's own "Out of disc space" is a full TV, like the app service's 116.
check('118, -3', 'Out of disc space', { name: 'Nuvio' }, 'NO_SPACE', 'Nuvio was not installed');
check('118003', '', { name: 'Nuvio' }, 'NO_SPACE', 'storage is full');
// No room, with a drive as the target: the drive is what is full, not the TV.
check('116', '', { name: 'Nuvio', installPath: '/opt/media/USBDriveA1' }, 'NO_SPACE', 'that was the USB drive');
check('118, -3', 'Out of disc space', { name: 'Nuvio', installPath: '/opt/media/USBDriveA1' }, 'NO_SPACE', 'Free some room on the drive');
check('116', '', { name: 'Nuvio' }, 'NO_SPACE', 'its storage is full');
console.log('PASS: refusals read as another certificate (removable), a rejected certificate, a Tizen version too low, or as the TV said');
