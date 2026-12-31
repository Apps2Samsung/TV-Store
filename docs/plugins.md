# Plugins

There are two kinds. A **space** in the store is what this page is mostly about. An **installer on
the TV** is a program on the set itself that TV-Store hands its installs to: see
[An installer on the TV](#an-installer-on-the-tv) at the end.

A plugin is a space of its own in TV-Store: one card in the Hubs row, and behind it the plugin's
apps in the plugin's own colours and words. Its maker writes one JSON file and keeps it at an
address of their own. TV-Store holds nothing about any one plugin, so a maker changes their space
without a TV-Store release.

## For the person at the TV

Settings, Plugins lists every plugin this TV knows, with a switch each.

- **From the catalog**: listed by the signed TV-Store catalog. On until you turn it off. Off takes
  its card, its space and its apps out of the store (rows and search).
- **Added by you**: added by its address. TV-Store shows what it is and asks before it adds it, and
  again before it is turned on in Settings. Off, it changes nothing in the store. It can be removed.
- **Runs its own code**: the plugin brings a script. See "A plugin's own code" below for what that
  script can and cannot do.

Adding one by address: Settings, Plugins shows a code for a phone (`http://<TV>:8077/plugins/new`).
Paste the address of the plugin file there, and the TV asks. Apps2Samsung on a phone or PC sends
the plugins added there the same way.

A plugin whose file does not load, or is not a plugin, is listed with why, and the store is as if
it were not there: its category shows as a category like any other.

## Make your own

The quickest start is the [plugin template](https://github.com/Apps2Samsung/plugin-template): click
**Use this template** and follow its five steps, all on GitHub. The same two files are here in
[`docs/plugin-template`](plugin-template): `plugin.json`, and `plugin.js` if you want code of your
own.

1. **Copy `plugin.json`** and fill it in: an `id` of your own, your name, your words, your colours,
   and the catalog `category` whose apps your space shows.
2. **Put it at an https address you control.** A file in a public GitHub repository works: use its
   raw address (`https://raw.githubusercontent.com/<you>/<repository>/main/plugin.json`).
3. **Try it on your own TV.** Settings, Plugins shows a code for a phone; paste the address there
   and say yes on the TV. Or add it in Apps2Samsung (Settings, Plugins on the desktop and the
   phone, `plugins add <address>` in the CLI) and send it to the TV from the TV-Store page.
4. **Get your apps into the category.** A space shows the catalog apps of its `category`. Apps come
   into the catalog through
   [tizen-community-packages](https://github.com/Apps2Samsung/tizen-community-packages), with your
   category on each.
5. **Ask to be listed**, if you want every TV-Store to show your space without anyone adding it:
   fill in the
   [List a plugin](https://github.com/Apps2Samsung/tizen-community-packages/issues/new?template=list-plugin.yml)
   form with your plugin's `id` and address. Until then people add it by its address, and TV-Store tells them it
   is not from the catalog.

After that the file is yours: change your words or colours and every TV follows within minutes,
with no TV-Store release.

## For a maker: the file

```json
{
  "schemaVersion": 1,
  "id": "retro-shelf",
  "name": "Retro shelf",
  "by": "Someone",
  "mark": "RS",
  "tagline": "Emulators and front ends",
  "description": "What this space is, in your words.",
  "badge": "Experimental",
  "category": "retro",
  "heading": "Emulators",
  "colors": {
    "ground": "#101418", "panel": "#1B222B", "panelFocus": "#27313D",
    "accent": "#F9A8D4", "accentStrong": "#EC4899",
    "text": "#FFFFFF", "body": "#C8D0DA", "muted": "#9AA6B4", "markGround": "#161B21"
  },
  "runtime": { "packageId": "org.example.runtime", "name": "Runtime", "missing": "not on this TV yet. The apps here need it." },
  "script": "https://example.org/plugin.js",
  "view": { "height": 240 }
}
```

| Field | What it is | Limits |
|---|---|---|
| `schemaVersion` | The format's version, `1` | Required. A higher one is refused with "update TV-Store". |
| `id` | The name the TV keeps the plugin under | Required. 2 to 32 of `a-z 0-9 -`. |
| `name` | On the card and at the top of the space | Required. 40 characters. |
| `by` | Who makes it | 40 characters. |
| `mark` | The letters on the tile | 3 characters; the first letter of the name when left out. |
| `tagline` | The card's second line | 60 characters. |
| `description` | The space's own words | 400 characters. |
| `badge` | A small label on the card | 24 characters. |
| `category` | The catalog category whose apps the space shows | Required. 2 to 32 of `a-z 0-9 -`. |
| `heading` | Above the apps | 60 characters; "Apps in <name>" when left out. |
| `colors` | The space's colours | Each `#RRGGBB`. One left out is TV-Store's own. |
| `runtime` | A package the space's apps need; the space says whether it is on the TV | `packageId` required when given. |
| `script` | The address of the plugin's own code | https only. 256 KB. |
| `view.height` | The room the script's frame gets, in px at 1920x1080 | 60 to 420, default 240. |

The file is at most 64 KB. Every text loses its control characters and is cut at its limit, and is
shown as text, never as markup. A file that breaks a rule is refused whole, with a sentence that
says which rule.

The apps themselves are catalog entries like any other, in the plugin's category. The plugin only
says how that category is shown.

### Getting listed

A plugin in the catalog is one line in the catalog's `plugins`: `{ "id": "...", "url": "https://..." }`.
The `id` must be the one in the file at that address. From then on the file is yours to change.

## A plugin's own code

A script never runs in TV-Store's own page. The TV fetches it (the service does, the frame cannot)
and puts it in a frame of its own inside the space:

- the frame is sandboxed with scripts allowed and nothing else, so it cannot reach TV-Store's page,
  its storage or what it keeps;
- its content policy allows no network at all, the service on the TV included; only inline script
  and style, and pictures over https;
- all that passes are messages, through `TVStore`:

```js
TVStore.on('init', function (m) {
  // m.plugin  { id, name, colors }
  // m.apps    [{ key, name, description, installed, update }]  the apps of this space
  // m.runtime { packageId, installed, version } or null
  // m.tv      { tizen }
});
TVStore.on('key', function (m) { /* m.key: left, right, up, down, enter */ });
TVStore.on('focus', function (m) { /* m.on: the remote came in or went out */ });

TVStore.open(appKey);   // opens that app's page; only an app of this space, and Install stays with the person
TVStore.height(px);     // asks for another height, 60 to 420
TVStore.leave();        // gives the remote back to the store
```

The remote reaches the frame with OK on it; from then on its keys arrive as `key` messages until
RETURN, or `TVStore.leave()`. The page is written anew when the store's content changes, and the
script then starts anew with a fresh `init`: keep nothing that must last.

What a script cannot do: install or remove anything, read certificates, settings or other apps,
reach the network, or change the rest of TV-Store.

## An installer on the TV

The second kind of plugin (0.3.80). A space, above, is fetched from an address and may install
nothing. An installer is the other way round: a program that already runs on the TV itself, with
the rights to install, that TV-Store hands its installs to. A rooted set's own package broker is
one; an app that holds the TV's developer connection and shares it is another. TV-Store holds
nothing about any one installer: it speaks the small protocol below, and whoever answers it on
this TV is the installer.

It has no `plugin.json` and is not listed in the catalog. A maker who also wants a card and a
space for their apps makes a space as well; the two are separate.

### For the person at the TV

Settings, Plugins shows **Installer on this TV** when a program on the TV answers. It is off until
you turn it on, and TV-Store first says what the installer is and what it will do. While it is on:

- installs go to it, and removals and the list on the On the TV page too when it offers them;
- when it signs apps itself, the TV needs no certificates from Apps2Samsung and counts as armed;
- when it asks on the TV before every install, the three "update automatically" switches wait:
  nothing is installed without somebody there;
- when it stops answering, TV-Store goes the way it went before (its own certificates, `sdbd`).

Turn it off and everything is as it was. TV-Store keeps which installer was turned on by its
`id`: another program behind the same socket is off until it is turned on too.

### For a maker: the socket

- A Unix stream socket at `/run/tv-store/installer.sock`, **owned by root**, that TV-Store's
  service may connect to (mode `0666`, and a Smack rule where the set needs one). Nothing is
  fetched and only root can put a socket there, so the program behind it has every right on the
  set already. A socket that another user owns is not taken, and Settings says so.
- One request per connection: TV-Store sends one line of JSON, the installer answers with one line
  of JSON and closes.
- Every request has `"tvstore": 1` and a `"method"`. Every answer has `"tvstore": 1` and
  `"ok": true`, or `"ok": false` with a `"code"` and a `"message"` for the person at the TV.

### `hello`

Who the installer is and what it does. Asked when the service starts and now and then after, with
three seconds for the answer.

```json
{ "tvstore": 1, "method": "hello" }
```

```json
{
  "tvstore": 1, "ok": true,
  "id": "tv-suite", "name": "TV suite", "by": "Someone", "version": "1.4",
  "about": "Signs apps with this TV's own certificate and asks before every install.",
  "signs": true, "levels": ["public", "partner"], "author": "<sha-256 hex>",
  "prompts": true,
  "types": ["wgt", "tpk"],
  "methods": ["install", "uninstall", "list"],
  "maxBytes": 134217728, "waitMs": 300000
}
```

| Field | What it is | Limits |
|---|---|---|
| `id` | The name the TV keeps the installer's switch under | Required. 2 to 32 of `a-z 0-9 -`. |
| `name` | Shown in Settings and in every message about an install | Required. 40 characters. |
| `by`, `version`, `about` | Who makes it, its version, one sentence on what it is | 40, 24 and 200 characters. |
| `signs` | `true`: it signs the package itself and gets it as it was downloaded. `false`: TV-Store signs first, with the certificates the TV was armed with, and the installer gets the signed file | Default `false`. |
| `levels` | With `signs`: what it can sign, `public` and/or `partner` | Required with `signs`. |
| `author` | With `signs`: the SHA-256 (hex) of its author certificate, DER. TV-Store updates itself through the installer only when its running copy was installed with that certificate | Optional. |
| `prompts` | `true`: it asks on the TV's screen before every install or removal, so TV-Store installs nothing unattended through it | Default `false`. |
| `types` | The packages it takes: `wgt`, `tpk` and/or `apk` (0.3.81). An `apk` is an Android app: see below | Required. |
| `methods` | What it offers: `install` is required, `uninstall` and `list` are the installer's choice | Required. |
| `maxBytes` | The largest package it takes; left out or `0` for no limit | |
| `waitMs` | How long TV-Store waits for an install or a removal | 30 s to 15 min, default 5 min. |

Texts lose their control characters, are cut at their limit and are shown as text, never as markup.
A hello that breaks a rule is no installer, and Settings, Plugins says which rule.

### `install`

```json
{ "tvstore": 1, "method": "install", "path": "/opt/usr/.../job-1.in.wgt", "type": "wgt",
  "package": "A2SProbe01", "app": "A2SProbe01.Probe", "name": "Probe", "version": "1.2.3",
  "signed": false, "waitMs": 300000 }
```

`path` is the package on the TV's storage, in TV-Store's own data folder: root can read it, and it
is gone once the installer has answered. `signed` says whether TV-Store signed it (never when the
installer signs). TV-Store has checked the download against the signed catalog before this.

```json
{ "tvstore": 1, "ok": true, "package": "A2SProbe01", "version": "1.2.3", "signed": true, "log": "install completed" }
```

An Android app (`"type": "apk"`, 0.3.81) only comes to an installer that names `apk` in its
`types`. TV-Store cannot read or sign one, so it arrives as it was sent, with `"signed": false`
and empty `package`, `app` and `version`, whether the installer signs Tizen packages or not.
`name` is the file's name. What becomes of it is the installer's: it answers with the `package` id
the app has on the TV. While such an installer is on, the upload page
(`http://<TV>:8077/upload`) takes an `.apk`; without one it refuses it and says why. Android apps
come from the upload page only, not from the catalog.

### `uninstall`

```json
{ "tvstore": 1, "method": "uninstall", "package": "A2SProbe01", "app": "A2SProbe01.Probe", "name": "Probe", "waitMs": 300000 }
```

Answer `{ "ok": true }`, or the code `NOT_INSTALLED` when the app is not there, which TV-Store
takes for gone. TV-Store never asks for its own removal. It also sends an uninstall first when the
person at the TV chose "Remove the old copy and install again" after a `CERT_MISMATCH`.

### `list`

```json
{ "tvstore": 1, "ok": true, "apps": [
  { "app": "A2SProbe01.Probe", "package": "A2SProbe01", "name": "Probe", "version": "1.2.3", "type": "wgt", "removable": true, "size": 123456 }
] }
```

Every app on the TV, the TV's own included (`"removable": false`). An entry without a usable `app`
or `package` id is left out. Without `list`, TV-Store reads the TV's own listing over `sdbd` as before.

### Refusals

```json
{ "tvstore": 1, "ok": false, "code": "DENIED", "message": "", "log": "" }
```

| Code | Meaning | What TV-Store does |
|---|---|---|
| `CERT_MISMATCH` | The app is on the TV, installed with another certificate | Offers to remove the old copy and install again. With an installer that does not sign, the TV's next certificate is tried first |
| `DENIED` | The person at the TV said no on the installer's prompt | Says so |
| `PROMPT_TIMEOUT` | Nobody answered the prompt | Says so, and to try again |
| `BUSY` | The installer is doing something else | Says to try again |
| `TOO_LARGE` | The package is larger than the installer takes | Says so |
| `TV_OWN_APP` | The app belongs to the TV or to the installer, and stays | Says so |
| `NOT_INSTALLED` | `uninstall`: the app is not on this TV | Takes it for gone |
| `REFUSED` | The installer does not take this package, for the reason in `message` | Shows the reason |
| `FAILED`, or any other | Anything else | Shows the code and `message` |

When the TV's own installer spoke, put its words in `log` (`install failed[118, -12], reason: ...`).
TV-Store reads them the way it reads `sdbd`'s and says what they mean, whatever the code.

### A demo with a real project behind it

[`demos/tizenforge-installer`](../demos/tizenforge-installer) is an installer for a TV that was set
up with [TizenForge](https://github.com/TizenForge): one Python file that hands an `.apk` to
TizenForge System and installs a `.wgt` or `.tpk` with the TV's own package tool. It is a demo,
not part of TV-Store and not part of TizenForge, and it has not run on a TV.

### An example that runs

[`docs/plugin-template/installer.js`](plugin-template/installer.js) is an installer in about a
hundred lines of Node: the protocol in its lower half, to copy or to write again in the language of
your program, and in its upper half the part that is yours. As it stands it installs nothing and
keeps a list in memory, so you can watch TV-Store talk to it:

```
A2S_INSTALLER_SOCKET=/tmp/installer.sock node tizen-app/service/index.js
node docs/plugin-template/installer.js /tmp/installer.sock
```

`A2S_INSTALLER_SOCKET` points the service at a socket of your own for a try on a PC; a socket named
that way is not asked who owns it. `test/installer-plugin.test.js` runs the real service against
that example.

The protocol is at version 1 and was written before any installer spoke it. A field or a code that
your installer needs and that is not here: open an issue, it can be added.

## What to know

- The TV cannot check a web server's certificate (its list of authorities is too old), so a plugin
  file is only as sure as the network it came over. That is why every field is checked and shown as
  text, and why a script gets a closed frame.
- The frame's limits rest on the TV's browser engine honouring `sandbox` and the content policy.
  They were tested against the page's code, not yet on a TV of every Tizen version.
- A backup carries the plugins added by address and the catalog plugins that were turned off. After
  a restore an added plugin is off until it is turned on again.
- An installer on the TV is known from a fake one in the tests only: no real installer speaks the
  protocol yet, and no TV has run one.
- The first plugin is TizenForge. What TV-Store 0.3.56 had built in for it is now its plugin file;
  `test/fixtures/plugins/tizenforge.json` is a copy the tests use.
