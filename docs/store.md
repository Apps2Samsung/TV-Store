# The store on the TV

## The app sheet

In an app's sheet with more than one variant, **OK** on a variant picks it. **Right** on a variant
goes to the buttons at the foot (Install first), and **Left** on the first button goes back to
that variant (#185, since 0.3.53). The buttons stand under the list, so in a long list (Jellyfin
has 40 builds) Down alone took one press per row. Right does not pick the variant (since 0.3.54;
in 0.3.53 it did): Install installs the build you picked with OK, and the line under the
buttons names that build.

## Pins, search by developer

- **Pin** in the app sheet pins that build of the app (the variant picked in the list) to a
  **Pinned** row at the top of the store, remembered on the TV. A pinned card shows that build's
  own state: its version, "Installed", or "Update to v…" when the catalog has a newer one; OK
  opens the sheet on that build. **Unpin** takes it off again.
- **Pin** on the On the TV panel does the same for the build on the TV, and the list marks a pinned
  app **Pinned** (#102).
- **Hubs**: a row for other homes for apps, each with one card, above the Pinned row. It shows only
  when it has a card.
  - **Vetro** (#102): while Vetro (`vetrotvapp.app`) is on the TV it has a purple "Needs root" card
    here, and OK opens it. It leaves the row when it leaves the TV. Up to 0.3.55 this card led the
    Pinned row.
  - **TizenForge** (Apps2Samsung#1262): while the catalog lists apps under the category
    `tizenforge`, they stand behind one card here and not among the categories: no chip and no row
    of their own. OK opens the TizenForge space: those apps as lines of cards, in TizenForge's own
    colours, with a line that says whether its Android runtime (`io.github.tizenforge.atl`) is on
    the TV. RETURN, or "Back to TV-Store", leaves it. TizenForge is an independent project; the
    space lists what the catalog has of it and installs it the way the store installs any app.
    Search finds these apps from the store as before.
  Vetro's own "Get apps" opens TV-Store the other way round (see [Opening TV-Store from another app](other-apps.md)).
- Apps whose builds share one package id (all Litefin builds are `LitefinApp`) cannot be told
  apart by the TV. TV-Store remembers which file it installed itself; for an app installed from
  a phone or PC, pin the build you have and TV-Store treats that as the installed one, on the
  On the TV page and for updates.
- Two apps can share a package id too: TizenTube itself and the group of its forks, also named
  TizenTube, are both `xvvl3S1TT1` (Apps2Samsung#1252). TV-Store writes down which of them it
  installed (since 0.3.57; for a copy it installed before that, as soon as the version on the TV
  matches one of them only, since 0.3.58). For a copy from a phone or PC the version decides: the app whose file
  has that version, else an app that is not behind the TV (a copy newer than everything an app
  offers is not that app's), else the one the catalog lists first. The On the TV row shows the icon
  of the build the TV has, and an update of an app with several builds says which build it is.
- **Jellyfin builds** (#124) all declare version `0.1.0`, the wrapper's own, so the TV cannot tell
  a 12.4 from a 12.5. The catalog gives each build's jellyfin-web version as `web_version`
  (Apps2Samsung#1117), and TV-Store shows and compares that one: it writes it down when it installs
  a build, and a higher one in the catalog is an update that joins **Update all**. Only the version
  counts, not the build date: upstream rebuilds several times a day. A Jellyfin that TV-Store did
  not install itself (from a phone or PC, or before 0.3.33) has nothing written down: its version
  reads as not known with the catalog's next to it, and no update is offered, since TV-Store's
  plain package would replace a copy Apps2Samsung built with your server, sign-in and plugins.
  Installing it from TV-Store once settles it. The record is kept per package id and leaves with
  the app; a build without a `web_version` is compared as before.
- The search box opens the TV keyboard only on OK, so moving past it (to Settings, say) leaves
  the keyboard closed. Done, Cancel or Back closes the keyboard and keeps the text; Back again
  clears the search.
- The search box also matches the developer's name, and "by *developer*" in the app sheet is a
  link: OK shows every app by them (as Apps2Samsung does on the phone and PC).
- The search box searches the page it stands above (#126). On the store that is the catalog.
  Under **On the TV** it narrows the list down to the apps on the TV that match: the catalog's by
  name, description or developer, the removed ones by name, the others by name or id. Back clears
  the search and shows every app again; the next Back goes to the store.
- On the TV page, **▶** from an app in the list goes to its panel on the right (Details or
  Update, Open) and **◀** comes back to the list.

## Uninstalling apps

**On the TV** lists every app the TV has, not only the catalog's (#142): under the catalog's apps
come **Other apps** (installed from Samsung's own store, from a phone or PC, or with a file) and
**Built into the TV**. The list is the TV's own, read over its developer connection
(`0 vd_applist`), so it needs what an install through `sdbd` needs: Developer Mode on, Host PC IP
at the TV's own address or `127.0.0.1`. Without it the catalog's apps still show and a note above
the list says why the rest does not. A TV that does not finish its answer is given up on after
20 seconds (`NO_LISTING`), and the connection is let go; before 0.3.44 such a request never
ended and every later one was told that an install was running, until TV-Store was started again.

The apps that are not in the catalog show the icon they have on the TV. Those icons are as large
as their developer made them, so the page draws each one once on a canvas of at most 192 px and
shows that copy; with the originals the list stuttered on a Tizen 6 set. Where the browser cannot
do that, the icon shows as it is, and an app whose icon the TV does not hand over keeps its
letter.

Every app has **Uninstall** in its panel, except TV-Store itself (remove that from the TV's Apps
menu). It asks first, with Cancel under the remote, and says what goes: the app and everything it
keeps on the TV. A catalog app can be installed again from the store; anything else cannot, and
the question says so.

- The TV says per app whether it can be removed (`is_removable`, what its own Apps menu offers
  Delete for). On many sets that includes apps that came with the TV, Netflix among them.
- An app the TV lists as its own is tried all the same when you ask: the TV has the last word. Its
  refusal shows in its own words, and the app stays.
- An app counts as removed when the TV's list, read again, no longer has it; the words of the
  TV's answer differ from set to set.
- The service removes only an app the TV's list names, with the id from that list, and only for
  the TV-Store screen: `POST /uninstall { token, id }` takes the page token, like an upload's
  install. `GET /tvapps` is the list.
- Not while an install runs: the TV takes one developer connection at a time.

## Categories

The community catalog decides the categories: its `categories` (`{ id: name }`, in the order the
store shows them) and `category_colors` (`{ id: "#RRGGBB" }`, the tile colour). A category can
be added, renamed or dropped there without a new TV-Store. An app whose category the catalog
does not list goes under "Other", and so does every app when the catalog names none of its own;
a catalog without `categories` keeps the seven built-in ones, and a category without a colour
gets one from the built-in palette. Both fields come through Apps2Samsung's `resolved.json`.

## Recently added

Before the category rows the store shows **Recently added** (#178, since 0.3.51): the ten newest
apps of the community catalog, newest first and by name within a day. The catalog says per file
the day its app came in (`added`, a UTC date as `YYYY-MM-DD`). An app with several files is as old
as its first one, so a new variant does not make an old app new. A file without `added`, or with
something that is not such a date, counts as old. The row is left out when no app has a date.

An app added in the 14 days before the catalog was signed has a **New** badge until it is on the
TV. The days count from the catalog's own date (`generatedAt`), not from the TV's clock, which can
be wrong. Apps from the manifest providers and from independent repositories have no date and
are not in the row.
