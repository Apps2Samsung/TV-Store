# How it works

A Samsung TV only installs sideloaded packages through its developer connection (`sdbd`), the
same door Apps2Samsung uses from a PC. TV-Store is a web app with a small background service that
acts as the TV's own PC:

1. downloads the package from the catalog (or from an [independent repository](sources.md)
   you added) and checks it against the SHA-256 that catalog gives it,
2. signs it on the TV with your certificate (the same signatures Apps2Samsung makes),
3. pushes it to the TV's own `sdbd` and has that install it (or, with the Settings switch **Try
   the TV's own installer** on, hands it to `wascmd` on the TV itself first, #57 below).

The TVs cannot check today's HTTPS certificates (their certificate store is too old), so TV-Store
trusts the content instead: the catalog (`resolved.json.signed`) is signed by the Apps2Samsung
catalog workflow and checked against the key built into TV-Store, and a package installs only when
its hash matches that catalog. While TV-Store stays open it reads the catalog again every ten
minutes, so a new app or version shows, and an app that left the catalog goes, without closing it.

App icons (#66) take the same road. The catalog names an icon per package file with its SHA-256
(`icon`, `icon_digest`, published by the Apps2Samsung catalog snapshot next to `resolved.json`),
the service fetches it, keeps it only when its bytes hash to that, caches it in its data folder and
serves it to the screen at `GET /icon/<sha256>`. The webview never fetches from apps2samsung.com
itself. An app without an icon in the catalog, or whose icon does not check out, keeps its letter
tile.

For the `sdbd` way, Developer Mode's **Host PC IP** on the TV must be set to the TV's own address
or to `127.0.0.1`. TV-Store tries both and uses whichever the TV lets in, so a rooted TV (pinned
at `127.0.0.1`) installs too.

**`wascmd` from the service (#57), off by default since 0.3.20.** `sdbd`'s `vd_appinstall` is itself a wrapper around
`/usr/bin/wascmd`, and TizenBrewInstaller runs that binary straight from its Node service, so the
Host PC IP never comes into it. From 0.3.16 to 0.3.19 TV-Store's service did the same first; since
0.3.20 only when the Settings switch **Try the TV's own installer (wascmd)** is on, because every
retail set tried so far has either refused the run or died starting it (next two paragraphs). With
the switch on: when
`/usr/bin/wascmd` is there and this Node can start a process (`child_process` on Tizen 3; the
binding it is built on, `process.binding('spawn_sync')`, on Tizen 4 and later, where the module is
stripped), the signed package goes to `wascmd -i <id> -p <file>` (arguments as a list, no shell)
and its reply is read exactly like `vd_appinstall`'s. When `wascmd` did not get to install (not
there, not allowed under the service's label, "cannot working in released image", nothing printed)
the install falls back to `sdbd` as before, and the log says so. The binding is synchronous, so
the service answers nothing while `wascmd` runs; the page's install call waits longer than that.
Right before the first install the log also gets what `wascmd` prints without arguments (its
flags; no document gives them, the uninstall one in particular), so a real set's log is where they
get read from. Until then, removing an old copy for a replace still goes over `sdbd`; when `sdbd`
cannot be reached while `wascmd` does the installs, the replace stops with `REPLACE_NEEDS_SDB` and
says what to do instead of running into the same certificate mismatch.

**What starting `wascmd` can cost (#67, #68).** On two Tizen 9 sets (2023 models on the 2025
firmware) 0.3.16 and 0.3.17 did not come up at all: the service ran `wascmd` without arguments at
start-up for its usage text, and that fork took the shared `wrt-service` process down on most
starts, before the service listened ("Launched, but nothing answers on port 8077"); on the starts
it survived, the TV refused the run with `EACCES`. So the service starts nothing before the first
install, and guards that in three ways. It asks the kernel first, without a fork, whether it may
run the binary at all (`access(2)` with `X_OK`, which the file's mode and the TV's Smack labels
both answer; the log says `this service may not run it: EACCES` and installs take `sdbd`). It
keeps a marker file (`.a2s-wascmd-running` in the data folder) from before the first process
starts until `wascmd` answered, so a service that finds it at the next start knows the last run
died inside that call, says so, keeps to `sdbd` and remembers that in `.a2s-installer.json`; a
spawn that fails outright (`EACCES`, `ENOENT`) is remembered the same way. And since 0.3.20 the
whole path is opt-in: the Settings switch **Try the TV's own installer (wascmd)** is off by default,
so every install goes through `sdbd` as before 0.3.16; turning it on hands installs to `wascmd`
first, and turning it off and on again forgets what the service learned, so `wascmd` gets one more
try. The choice is kept in `.a2s-installer.json` as `mode: 'auto'` with `optIn: true` (a file from
0.3.18 or 0.3.19 saying `auto` meant the default then and is not read as a choice).
`A2S_INSTALLER=sdb` or `auto` in the service's environment overrides it for a test. `/ping` reports it
(`installer: { mode, env, wascmd: { path, present, executable, denied, spawn, available }, off,
last }`), `POST /settings { installer: { mode: 'auto' | 'sdb' } }` flips it, and the log's second
line at start says which way installs will take.

**A Tizen 5.0 set (2019) says the same, one step further in (#57).** There `child_process` is present, `access(2)` allows the run, and the service hands the signed package to `wascmd`; that fork takes the service down before anything is installed, so no reply and no usage text ever reach the log. The next start finds the marker and keeps to `sdbd`. With that, every retail set tried (Tizen 5 and 9) has either refused `wascmd` or died starting it, which is why the switch above is off by default: `sdbd` over the TV's own address or `127.0.0.1` is the path that installs.

The screen talks to the service over HTTP on port 8077. Apps2Samsung writes the TV's own IP into
TV-Store when it installs it, because Tizen 10 may not let a page reach its service over
`127.0.0.1`; when that address stops answering, TV-Store tries the TV's current IP and loopback.
The service only answers the TV itself, except for its log.

## Tizen 9 and 10

Since 0.3.9 TV-Store runs on 2025+ sets (Tizen 9 and 10). Those sets start a web service through
the `Service` class of the `wrt:service` module, so TV-Store starts its service that way there and
as before on older sets.

Set Host PC IP the same way as on any other TV: the TV's own address (shown in TV-Store) or
`127.0.0.1`. TV-Store tries both; only a Host PC IP pointing at a phone or PC turns the install
away, and TV-Store says so.

## When the service stops

The TV can stop TV-Store's background service while TV-Store stays open, as when the TV goes to
sleep with the store on screen: the page came back and every action failed. `config.xml` asks the
platform to restart the service (`auto-restart`; `on-boot` is there too since 0.3.45, for updates
while TV-Store is closed), and the page starts it again itself, the way it does at start-up, when the TV wakes it up
and the service does not answer, or when the service misses three checks in a row (about 9 s).
Only when that start fails too does the page say "The TV-Store service stopped".

### Two services at once

A TV with a newer Node keeps the service of a TV-Store copy running after an update replaced it,
and can start a second service next to it. The page talks to whichever has port 8077, with the
token of the one that started last, so with an older service on the port everything that needs
the token was refused until the TV restarted (#41). From 0.3.49 on, a service that finds the port
taken asks the one that holds it to let go (`POST /handover` with its own token), and the holder
does when the asker's token is the one in the token file: the service that started last. Not in
the middle of an install; the asker tries again every second. A service older than 0.3.49 does
not know the question and keeps the port until the TV restarts.

### An update under a service that keeps running

A 2026 set (Tizen 10) kept the service, its process and its code through an update and a
reinstall. A start then only called `onRequest` of the old code, and `stop()` of `wrt:service`
was refused. What works there is `exit()`, called by the service itself: the next start loads the
code that is on the TV. So the service ends itself after an update it installed, when `/ping`
finds that its file on the TV is another one than it was loaded from, and when the TV starts it
again after it let go of its port. Not in the middle of an install. `/ping` answers 503 with the
code `RESTARTING` first, and the screen starts the new service once nothing is on the port. It
never asks for a start while a service answers: on that set such a start got no answer, and the
page could not start the new service after it either. Where the service cannot end itself it goes
on as before, and takes its port back when it is started without one.

## A newer catalog format

The official catalog has a format version (`schemaVersion`, see
[Versioning](https://github.com/Apps2Samsung/tizen-community-packages/blob/main/docs/catalog.md#versioning)).
TV-Store knows version 1, both for the signed snapshot and for the community catalog inside it. When
either says a higher number, TV-Store keeps working with what it understands (the signature and every
file's hash are still checked) and shows a banner asking to update TV-Store from Apps2Samsung; the log
says `catalog: format version N`. A breaking change is announced 30 days ahead, so an up-to-date
TV-Store doesn't see it.
