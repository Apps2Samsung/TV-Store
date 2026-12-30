# Plugins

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

## What to know

- The TV cannot check a web server's certificate (its list of authorities is too old), so a plugin
  file is only as sure as the network it came over. That is why every field is checked and shown as
  text, and why a script gets a closed frame.
- The frame's limits rest on the TV's browser engine honouring `sandbox` and the content policy.
  They were tested against the page's code, not yet on a TV of every Tizen version.
- A backup carries the plugins added by address and the catalog plugins that were turned off. After
  a restore an added plugin is off until it is turned on again.
- The first plugin is TizenForge. What TV-Store 0.3.56 had built in for it is now its plugin file;
  `test/fixtures/plugins/tizenforge.json` is a copy the tests use.
