# A fork that kept another app's package id

Forks often keep upstream's package id: tacplayer ships the official Jellyfin id `AprZAARz4r`.
Installing one used to replace the app with that id, and its data (#84). Now, before signing,
the service reads the package's `config.xml` id and `<name>`, and the page tells it which apps the
TV has (package id and names, from `tizen.application.getAppsInfo`):

- **Not on the TV, or the same name** (case and spaces aside): installs under its own id, as before.
  The same name means the same app, so updates and variants of one group are not renamed.
- **A different app has the id, `.wgt`:** installs as a separate app under an id of its own. The
  done screen says "Installed as a separate app, because Jellyfin already uses this id."
- **A different app has the id, `.tpk`:** native code can hardcode its own paths, so it is not
  renamed. The install stops with "Already on your TV: …", and the screen offers **Cancel** or
  **Replace it**.

**The new id is the same in every client** (Apps2Samsung#1028), so an app renamed by TV-Store is
found and updated by Apps2Samsung, and the other way round. It is the first 10 characters of
`base62(sha256("a2s-pkgid-v1:" + key))`, one character per byte (`byte % 62`, alphabet
`0-9A-Za-z`). The key names the catalog entry, so it does not change between versions:

| Where the file comes from | key |
|---|---|
| Official catalog, community package | the entry's `repo`, `/`, its `file`: `sfsdffesfsfg-cloud/tacplayer/tacplayer.wgt` → `ln9ooxgrYz` |
| Official catalog, provider of its own | `owner/name` from its GitHub releases URL, `/`, the asset's name: `jeppevinkel/jellyfin-tizen-builds/Jellyfin.wgt` → `NlEuwl5oL0` |
| Independent repository | the repository's URL (the `repository.json.signed` one it was added under), `/`, the asset's name |

The rewrite is what Apps2Samsung's `PackageIdRewriter` does. The old id is replaced as a whole
token in `config.xml` (the application id and package, and the service components' ids) and in
every text file of the package (`.js`, `.html`, `.json` and the like, for an app that launches its
own service by id). Signatures are dropped, and the package is then signed like every install.

Once renamed, updates land on that copy. The service finds it by the derived id, so a copy
Apps2Samsung renamed counts too, and another build of the same app goes to the same tile. Each
rename is kept in the data folder (`.a2s-package-renames.json`: original and new package and
application id, the key, the source). The page gets every catalog file's derived id from
`GET /pkgids`. With those, the Installed badge, the update check, Open and the certificate the app
was signed with all follow the renamed copy. The package's own id on the TV stays with the other app.
