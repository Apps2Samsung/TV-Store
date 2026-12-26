# From a phone or PC browser

## Your own app (.wgt, .tpk or .apk)

Open `http://<TV IP>:8077/upload` on a phone or PC in the same network (Settings shows it as a QR
code), pick a `.wgt`, `.tpk` or `.apk` and send it. The TV keeps the file and TV-Store asks on screen:
who sent it, what the package calls itself, its hash, then **Install on this TV**, **Not now** or
**Discard**. Nothing installs until OK is pressed on the remote. The file is signed with your
certificate and installed like a catalog app, without the catalog's hash check (the file is yours).

One file waits at a time (a new one replaces it), at most 400 MB, and a `.wgt`/`.tpk` must be a Tizen
package (a zip with `config.xml` or `tizen-manifest.xml` at its root).

An `.apk` is wrapped on the TV in a TizenForge wrapper package (`bin/TizenForge.Loader.dll`,
`bin/libtfloader.so`, the APK under `shared/res/app/`, a manifest, session.json and apk.json) before
the screen asks, so an Android app can be installed from a browser the same way. This needs the
TizenForge Android runtime (ATL) on the TV and its two loader files in the service's runtime folder
(`/opt/usr/apps/A2STVStore/res/atl/` — the service runs under its own Smack label and cannot read
the ATL package's files): copy `TizenForge.Loader.dll` and `libtfloader.so` from
`/opt/usr/apps/io.github.tizenforge.atl/bin/` there. Without them the upload is refused and no
file waits. The upload page is open to the
network like the log; the install is not: only the TV-Store screen can start it, with a key the
service writes into the app's private data folder at every start, where no other app on the TV
can read it. The TV must be armed first.

If the TV already has a different app under the file's package id, the screen says so ("Already on
your TV: …"). A file sent this way has no catalog entry to derive another id from, so installing
it replaces that app.

## Browse and install from a phone or PC

Open `http://<TV IP>:8077/` on a phone or PC in the same network (Settings shows it as a QR code
while **Install from a browser** is on, which it is by default). The page shows the store as
TV-Store on the TV sees it: every app the Settings let through, with **Installed**, **Update to
vX**, the TV's model, Tizen version, certificates and free space, the install that is running and
what is queued after it. **Install**, **Update** and **Update all** there ask the TV-Store screen
to do it, and it installs exactly as if OK was pressed on the remote: the same build choice,
signing, checks and questions, a toast saying which phone or PC asked, and the progress on the TV
and on the page. Nothing is installed by the service on a browser's word alone.

So TV-Store has to be open on the TV; the page says when it is not. An app that cannot be installed
from there says why on the page: it needs Apps2Samsung on a phone or PC (user settings, root, an
injector, settings from an independent repository), a newer Tizen, a Partner certificate, the build on the TV is not known, or it came from
another source and switching needs a yes on the TV. Questions that come up during an install
(another app has the package id, another certificate installed it) are answered on the TV.

Who may use it: anyone on the network, like `/upload`, unless devices are picked under **Devices
that may connect** in Settings (the relay's allow list), which then holds here too. The page is served only under an IP address or a LAN name (not
a public name pointed at the TV), and an Install from another web site (its `Origin`) is refused.
The page loads nothing from outside the network.

How it works: the TV-Store screen sends what it shows to the service every 3 seconds
(`POST /store/state` with the page token; only the whole picture when it changed), a browser reads
`GET /store/state` and asks with `POST /store/install { key }` or `{ all: true }`, and the screen
takes the request in the answer to its next send and reports back with `POST /store/ack`.

### Apps with settings

Some apps need a value typed in before they install: a server address, an API key, a port (the
catalog's `user_settings`, the same form Apps2Samsung shows). On the browser page their button opens
a form; the values go to the service, are checked against the signed catalog (required, digits,
range, the field's pattern), kept on the TV and written into the package before it is signed,
exactly as Apps2Samsung writes them (`usersettings.js`: an exact-text replacement, every
occurrence, quotes escaped; a package whose text changed upstream is not installed). An update from
the TV writes the same values again, so Update and Update all keep working for these apps. **Change
its settings** on the page installs an app that is current again with the new values.

On the TV such an app's page shows a QR code that opens its form on a phone (`/#app=<key>`). Without
saved settings, an app with a required setting says it needs them first (`NEEDS_SETTINGS`), and an
app that is on the TV with settings typed on the phone or PC that installed it is not updated from
the TV (`SETTINGS_ELSEWHERE`): the update would drop them. Enter them on the page once, or update it
from Apps2Samsung. An app with only optional settings installs as published.

The values can be credentials: kept in TV-Store's private data folder (`.a2s-user-settings.json`,
mode 0600), never logged, never sent back to a browser; `/ping` and the page only say which fields
are saved, and a form leaves a saved field as it is when left empty. Only the official catalog's
apps get settings here; an independent repository's app with settings stays for a phone or PC.
