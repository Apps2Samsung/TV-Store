# Independent repositories (sources)

Developers can publish their own **signed repository** of Tizen apps, Cydia-style, without going
through the official catalog (#82, part of
[tizen-community-packages#208](https://github.com/Apps2Samsung/tizen-community-packages/issues/208)).
The format, the signature, the key fingerprint and the rules every client applies are specified in
[tizen-community-packages: docs/repositories.md](https://github.com/Apps2Samsung/tizen-community-packages/blob/main/docs/repositories.md),
with a ready-to-copy publisher template next to it. TV-Store lists those apps next to the official
catalog's and installs them the same way: downloaded, checked against their hash, signed with your
own certificate, installed.

## Adding one

You add a repository in **Apps2Samsung** on a phone or PC, which shows its name, address and key
fingerprint and asks you to approve them (Apps2Samsung#1018). Then, under **TV-Store** for that TV, **Send
sources to TV** hands the approved repositories to TV-Store, over the same connection arming uses.
TV-Store checks each one and asks on screen before it keeps it: name, maintainer, address, how many
apps, and the full key fingerprint (64 hex characters, compare it with what Apps2Samsung showed),
then **Add source** or **Don't add**. A source that does not check out is shown with why, and only
**Close** is offered.

There is no way to type a repository address on the TV. The TV cannot validate HTTPS, so it has no
safe way to decide on a key by itself: a key fetched over an unchecked connection could be anyone's.
So what the TV trusts is the **fingerprint**, and a fingerprint reaches the TV only from somewhere
that vouches for it: Apps2Samsung, where the user approved it, or the signed official catalog (a
moved app, below). The key itself may come along (`publicKeyPem`); when it does not, the service
fetches `repository.pem` next to the manifest and keeps it only when its SHA-256 is that
fingerprint, which no swapped file can be. Either way the key is pinned on the TV from then on.
Fetching is the normal path, since the official catalog's `moved_to` carries a fingerprint and no
key. A publisher
who changes keys needs a new approval in Apps2Samsung and a new **Send sources to TV**; until then
the source stops loading, because its signature no longer matches the pinned key, and Settings says
so.

## What the TV checks

Every time it loads a repository (cached for 10 minutes, like the official catalog), the service
refuses it whole when any rule of the spec fails, with the spec's reason code in the log and in
Settings: larger than 8 MiB (`size`); no signature line (`no-signature`); a key that is not RSA or
has fewer than 3072 bits (`key`); a key other than the approved one (`fingerprint`); a bad signature
(`signature`); not JSON (`json`); a `schemaVersion` this TV-Store does not know (`schema-version`);
anything the schema does not allow, such as an `http://` download, a bad `digest`, or an icon
without `icon_digest` (`schema`); a URL at an IP address, `localhost`, `*.local` or with a user
name in it (`url`); a manifest that calls itself another repository than the approved one
(`repository-id`); dated more than an hour ahead (`future`); more than 7 days old (`expired`);
older than the last one accepted from it (`rollback`); and two providers with the same id, or one
`package_id` and version from two providers (`duplicate`). The fetch itself gives up after 60
seconds, 5 redirects or 8 MiB. `test/repos.test.js` runs every test vector of the spec through
this.

A file installs only when its bytes hash to its `digest`, and an icon shows only when it hashes to
its `icon_digest`, exactly as for the official catalog. A repository's own signing certificate
plays no part: TV-Store signs every package with your certificate, as always.

## On the screen

- Once the TV has a source besides the official catalog, every card says where the app comes from
  (**Official** or the repository's name), the app sheet says "from …", and a **From** row of chips
  under the categories filters the store by source. Without sources nothing changes.
- An app from a repository says in its sheet that the repository's signature means the files come
  from its publisher, not that Apps2Samsung reviewed them.
- **An installed app belongs to the source it came from.** The service remembers that per package
  (`.a2s-source-by-package.json`; a package it has no record for counts as the official catalog's,
  as before). Its "Installed" and "Update" state, **On the TV** and **Update all** come only from
  that source. Updates never jump to whichever source has the newest version.
- **The same app from two sources** shows as two cards. The other source's card says the app on
  the TV came from elsewhere, and its button reads **Install from *repository* instead**: pressing
  it is the explicit choice that moves the app, and from then on its updates come from there. The
  service refuses such an install (`SOURCE_SWITCH`) without that choice, whatever asks for it.
- A source that does not load says why under **Settings, Sources** and drops out. The official
  catalog and the other sources carry on. Nothing installs from a source that did not verify.
- `required_version` and the "Needs Tizen X" badge, Partner certificates (`cert_level`), 18+
  (`adult`) and root apps (`flags: ["root"]`) work for repository apps as for official ones.
- Pricing: an app flagged `paid` (stops working, or loses its main features, without payment) or
  `freemium` (the main job stays free) carries a "Paid" or "Freemium" badge, from the official
  catalog and from a repository alike (since 0.3.51). A free app has no badge. A flag this version
  does not know is left alone; before 0.3.51 it cost the whole repository.

## Apps that moved out of the official catalog

When an app leaves the official catalog for its developer's own repository, its manifest in
tizen-community-packages gets `moved_to: { url, fingerprint }` for a notice period (see
[Moving an app out of the official catalog](https://github.com/Apps2Samsung/tizen-community-packages/blob/main/docs/repositories.md#moving-an-app-out-of-the-official-catalog)).
TV-Store reads it from the signed catalog:

- While such an app is on the TV and still updates from the official catalog, the store shows a
  banner: "*App* has moved to the developer's own repository at *domain*", with **Add source** and
  **Not now** (remembered per repository). The app sheet says the same with the same button, and On
  the TV points there.
- **Add source** opens the usual confirmation, marked "Named by the official catalog". The signed
  catalog vouches for the key here instead of an approval in Apps2Samsung, and the repository id is
  read from the manifest (`moved_to` carries none). The service checks that the URL and fingerprint
  are what the official catalog names for some package (`NOT_MOVED` otherwise).
- Once added, every installed app the official catalog says moved there, that the repository
  lists, and that came from the official catalog takes its updates from the repository from then
  on, without a reinstall. When the repository is on the TV already, the button reads **Take updates
  from there** and does only that.

## Settings, Sources

Settings lists **Official** (always there, cannot be removed) and every repository on the TV: its
name, maintainer, address, the start of its key fingerprint, and when it last verified (with its app
count) or why it does not load now. OK on a repository offers **Turn off** / **Turn on** (off: its
apps are not shown and nothing installs from it) and **Remove**, which asks first. A removed
repository's apps stay on the TV, but get no updates from anywhere until Apps2Samsung sends the
source again. Adding sources happens only through Apps2Samsung.

## For Apps2Samsung (Send sources to TV)

Over the web inspector, like arming (`A2SStore.setCertificate`):

```js
A2SStore.addSources([
  { url: 'https://owner.github.io/tizen/repository.json.signed',   // https, a public host name
    repositoryId: 'io.github.owner.tizen',                          // repository.id, pinned
    fingerprint: '<64 hex: SHA-256 of the DER public key>',         // as the user approved it
    name: "Owner's Tizen apps",                                     // optional, shown until checked
    publicKeyPem: '-----BEGIN PUBLIC KEY-----…' }                   // optional; must match the fingerprint (saves a fetch)
])
// -> Promise of { ok: true, results: [{ url, repositoryId, added: true|false, name?, error? }] }
```

The promise resolves once the person at the TV has answered every source (`added: false` with
`error: 'declined on the TV'`, or why the source did not check out). `A2SStore.status()` (the
service's `/ping`) lists the sources on the TV (`sources: [{ url, repositoryId, fingerprint, name,
maintainer, domain, enabled, lastGeneratedAt, lastOkAt, lastError, lastErrorReason, ok, apps }]`,
never the key) and where each installed package came from (`sourceOf: { packageId: 'official' |
repositoryId }`). Sending a source the TV already has again is fine: with the same key it is turned
on again and keeps its rollback state; with a new key the TV says the publisher changed keys.

The service's own routes, for this TV only: `GET /sources`, `GET /sources/catalog[?fresh=1]` (every
source with its verified manifest or its error), `POST /sources/check` (verify without keeping),
and `POST /sources/add`, `/sources/enable { repositoryId, enabled }`, `/sources/remove {
repositoryId }`, which need the page's token, like an upload, because every app on the TV can reach
port 8077. `POST /install` takes `source` (`official` when left out) and `switchSource: true`.
`POST /sources/check` and `/sources/add` take `{ url, fingerprint, moved: true }` without a
`repositoryId` for a source the official catalog names in `moved_to`; `/sources/add` then answers
which packages it moved over (`source.adopted`) and the new `sourceOf`. The
sources are kept in `.a2s-sources.json` in the service's data folder.
