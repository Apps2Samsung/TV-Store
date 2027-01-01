# Apps2Samsung TV-Store

The Apps2Samsung catalog on the TV itself. Browse with the remote, press OK, and the app installs
as a real Tizen package, straight into the Apps row. No PC or phone in the loop after a one-time
setup. Next to the official catalog, TV-Store also lists apps from signed
[independent repositories](docs/sources.md) that you add in Apps2Samsung.

![The store](docs/screenshots/home.png)

## How it looks

The store above and the first two screens below are TV-Store 0.3.54 itself on the live catalog,
captured at 1920x1080 in a browser. The other three are the design they were built from.

| | |
|---|---|
| ![App sheet](docs/screenshots/app-sheet.png) The app, its variants, one button. | ![On the TV](docs/screenshots/on-the-tv.png) Your apps, updates first. |
| ![Installing](docs/design/C3-installing.png) Download, sign, install: four steps you can watch or walk away from. | ![Done](docs/design/C4-done.png) Done, with Open right there. |

![First run](docs/design/C5-first-run.png)

## Requirements

- **Apps2Samsung 3.0 or newer** on a phone or PC, for the one-time arming; 2.x has no Arm TV-Store
  button.
- A Samsung TV in Developer Mode. Tested on Tizen 5.0 (2019) and Tizen 10 (2025); TV-Store asks for Tizen 3.0
  (2017) or newer. Every app in the catalog asks for its own Tizen version; one this TV is too old for
  shows a "Needs Tizen X" badge and does not install from here (the TV would refuse it with
  `install failed[118, -19]`, #44). Where the app has a build for older sets, the sheet lands on that one.

## Setting it up

1. Install TV-Store from Apps2Samsung like any other app, with Developer Mode's **Host PC IP** set
   to your phone or PC as usual.
2. In Apps2Samsung, pick the TV, open **TV-Store** (a tab on the phone, a section on the PC; in the
   TV's Toolbox before Apps2Samsung 3.2) and press **Arm TV-Store**. That hands every signing
   certificate on that phone or PC to the TV once. The TV-Store screen turns green by itself.
3. On the TV, set Developer Mode's **Host PC IP** to the TV's own address (TV-Store shows it), or
   to `127.0.0.1`. Either one works; `127.0.0.1` is what a rooted TV is pinned to.
4. Pick an app in TV-Store and press OK. It installs into the Apps row; no phone or PC needed from
   here on. To keep using Apps2Samsung from a phone or PC as well, turn on **Connect from
   Apps2Samsung** under [Settings](docs/settings.md) instead of setting Host PC IP back.

## What it does

- **Installs and updates catalog apps on the TV**, by hand, with Update all, or by themselves.
  Pins, search by developer, Recently added, and Uninstall for every app on the TV:
  [The store on the TV](docs/store.md).
- **Signs with your own certificates**, Public or Partner, and finds the one an app was installed
  with: [Signing certificates](docs/certificates.md).
- **Works from a phone or PC browser too**: browse and install at `http://<TV IP>:8077/`, send your
  own `.wgt` or `.tpk`, fill in an app's settings:
  [From a phone or PC browser](docs/browser.md).
- **Independent repositories**, signed by their publisher and approved in Apps2Samsung:
  [Sources](docs/sources.md).
- **Keeps Apps2Samsung working** with Host PC IP at `127.0.0.1` through its sdb relay, and every
  other switch: [Settings](docs/settings.md).
- **Backup and restore** of TV-Store's own data, for after a reset or a firmware update:
  [Backup and restore](docs/backup.md).
- **A fork that kept another app's package id** installs beside that app:
  [Package ids](docs/package-ids.md).
- **Plugins**: a space of its own in the store, made and kept by its maker as one JSON file, on or
  off in Settings. TizenForge is the first. Make your own from the
  [template](https://github.com/Apps2Samsung/plugin-template): [Plugins](docs/plugins.md).
  A second kind is an installer on the TV itself: a program on the set that TV-Store hands its
  installs to, over a small protocol of TV-Store's own, off until turned on in Settings:
  [An installer on the TV](docs/plugins.md#an-installer-on-the-tv). Such an installer can take
  Android apps (`.apk`) too; [a demo](demos/tizenforge-installer) does that with TizenForge.
- **Other apps can open TV-Store** on an app's page:
  [Opening TV-Store from another app](docs/other-apps.md).
- **In your language**: TV-Store follows the TV's menu language when somebody translated it, one
  file per language that reaches every TV without a TV-Store update. Spanish is the first, and not
  complete yet: [TV-Store in your language](docs/translations.md).

Apps that need root, and files the catalog has no hash for, are greyed with a "Phone or PC" badge
and install from Apps2Samsung on a phone or PC instead. An app that needs settings typed in (a
server address, an API key) gets its form in a [browser](docs/browser.md#apps-with-settings).

## How it works

A Samsung TV only installs sideloaded packages through its developer connection (`sdbd`), the
same door Apps2Samsung uses from a PC. TV-Store is a web app with a small background service that
acts as the TV's own PC: it downloads the package, checks it against the SHA-256 in the signed
catalog, signs it on the TV with your certificate, and has the TV's own `sdbd` install it.
The details, `wascmd`, Tizen 9 and 10 and what happens when the service stops are in
[How it works](docs/how-it-works.md).

## The log

The service keeps its log on the TV, with the previous run's next to it, so it survives a crash.
Open `http://<TV IP>:8077/log.txt` on a phone or PC in the same network, or scan the QR code under
**Settings** (also shown when the service does not start), and attach it to a bug report.
When a bug report asks for more detail, turn on **Verbose logging** in
[Settings](docs/settings.md) first.

## Build and test

A `.wgt` is a zip of `tizen-app/`; no Tizen Studio needed.

```sh
scripts/build-wgt.sh        # -> dist/TV-Store.wgt
scripts/run-tests.sh        # every test, on the Node on PATH
```

The repository layout, each test, releasing and what is proven on which TV are in
[Development](docs/development.md).

## License

TV-Store is released under the [GNU General Public License v3.0](LICENSE) (GPL-3.0-only).
`tizen-app/js/qrcode.js` is [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)
by Kazuhiko Arase under the MIT License; its notice stays in the file.

### Reusing the code or the catalog

- **Code and texts**: GPL-3.0-only. You can build on them when your app is released under the GPL
  too, with its source. Taking parts into a closed-source app is not allowed.
- **The app catalog** is not part of this repository. It has its own terms, in
  [Licence and attribution](https://github.com/Apps2Samsung/tizen-community-packages/blob/main/docs/catalog.md#licence-and-attribution):
  credit it where your users see it, and share your own version under the same licence.
- **The name and the logo**: "TV-Store", "Apps2Samsung" and their icons are not covered by the
  licence. Don't use them as the name or icon of your own app or fork.
