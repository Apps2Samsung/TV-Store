# Settings

Press **▲** at the top of the list to reach **Settings**. The switches are remembered on the TV:

- **Install from a browser**: on by default (#101). Lets a phone or PC open
  `http://<TV IP>:8077/` and install from there while TV-Store is open; see
  [Browse and install from a phone or PC](browser.md#browse-and-install-from-a-phone-or-pc). Off, the page says so and refuses every Install.
- **Show adult (18+) apps**: off by default. Turning it on asks "I am 18 or older" first, as the
  phone app does; those apps then carry an 18+ badge.
- **Show beta versions** (#168): off by default, and then nothing of a beta shows. On: an app
  whose developer has a newer test version out has a **Beta x.y.z** label on its card, and its
  page has a **Version** choice, **Stable** or **Beta**, with Stable selected (Beta when the TV
  runs the beta). A beta is installed as the stable file, over the app; picking Stable and
  installing again goes back. The update check follows what is on the TV: a TV on the stable
  version is never offered a beta, a TV on a beta (or on a version between the stable one and
  the beta) is offered the next beta, or a newer stable version. TV-Store itself is the one
  exception: with the switch on it offers its own beta as an update. The data is the signed
  catalog's: the `beta` block on a file's entry in the community bundle, which names
  `<file>.beta` among the release's `beta_assets` and gives its SHA-256
  (tizen-community-packages#314), or `beta` on the asset of a provider with releases of its own
  (Apps2Samsung#1191). A block that names another file, a beta without a hash, one that is not
  newer than the stable version, or one with a package id of its own is not offered. Updates
  while TV-Store is closed do not install a beta; they wait for the screen.
- **Show apps that need a PC or phone**: on by default, so nobody thinks an app is missing; turn
  it off to keep the greyed "PC / phone" apps out of the list.
- **Plugins** (#206): OK opens the list of plugins this TV knows, each with a switch, where it
  comes from, and whether it brings code of its own. See [Plugins](plugins.md). A program on this TV
  that answers as an installer (0.3.80) is listed there too, off until it is turned on: while it is
  on, installs go to it. See [An installer on the TV](plugins.md#an-installer-on-the-tv).
- **Verbose logging**: off by default. Adds much more detail to the log: the sdb traffic, HTTP
  requests, the TV's network addresses and how long each install step took. Turn it on for a bug
  report and off again afterwards.
- **Try the TV's own installer (wascmd)**: off by default (#57). On, an install is handed to
  `/usr/bin/wascmd` by the service itself before `sdbd` is tried; on every retail set so far that
  has taken the service down, so it is there for anyone who wants to report what their TV does.
- **Connect from Apps2Samsung (sdb relay)**: on by default when Host PC IP is `127.0.0.1`, off
  otherwise (#52; the default since 0.3.28). The service checks once at start, and at every install
  over loopback, whether `sdbd` takes a connection on `127.0.0.1`, which it only does with Host PC IP
  at `127.0.0.1`; then no phone or PC reaches `sdbd` any other way, so the relay turns itself on
  (`relay.auto` on `/ping` and `GET /relay` says why). Turned on that way it is not saved as on, so
  a TV whose Host PC IP changes back gets it off again after the restart. Once the switch is used,
  on or off, that choice stands (`relay.chosen`), and a relay setting saved by an older TV-Store
  counts as a choice too. Since 0.3.53 a check at start that fails is repeated: after 5, 15, 30,
  60 and 120 seconds, and after that whenever the TV-Store screen opens or a phone or PC asks
  `GET /relay`, at most once in 30 seconds. Right after the TV starts (the TV starts the service
  by itself), `sdbd` on a 2022 set closed the one check although Host PC IP was `127.0.0.1`, and
  the relay stayed off until the TV started again. The TV's `sdbd` lets a
  connection in only from the address Developer Mode's Host PC IP names, so with Host PC IP at
  `127.0.0.1` (what TV-Store and a rooted TV want) no phone or PC can reach it. With this on,
  TV-Store's service holds port 26201 open on the TV and hands every connection to `sdbd` over
  loopback; `sdbd` then sees `127.0.0.1` and accepts, whatever the client's address. Set Host PC
  IP to `127.0.0.1` once, restart the TV, and Apps2Samsung 3.2 or newer connects to the TV from
  any phone or PC by itself (it reads the Host PC IP from the TV and dials the relay instead of
  26101). The switch says the address. While it is on, any device in your network can install
  through that port, unless you pick devices below. This switch lives in the service, not in the
  page's settings, so `/ping` reports it (`relay: { enabled, listening, port, sessions, allow,
  seen, error, served, failures, lastFailure }`).
- **Devices that may connect**: the phones and PCs that connected since TV-Store started, through
  the relay or with a browser, each with a switch (`relay.seen` on `/ping`, the TV only). With none
  switched on, any device in your network can connect. With one or more on, only those can, for the
  relay and for the store in a browser alike; a device that was kept out is listed too, so it can
  be switched on. This is the relay's allow list (`POST /settings { relay: { allow: [...] } }`),
  made with the remote instead of typed. The choice is kept on the TV; the list of who came by is
  not.

  Vetro (a TV manager) runs a background service that starts with the TV and restarts itself
  (`on-boot`, `auto-restart`), whether or not the Vetro app is open. That service keeps its own
  connection to `sdbd` open and shares it through an sdb tunnel on `127.0.0.1:26201`, the port
  this relay uses too (#90). `sdbd` takes one client at a time, so with Vetro on the TV every
  direct connection is turned away and this switch cannot start ("Another app on this TV already
  uses port 26201"); closing the Vetro app does not free it. Vetro opens that connection once and
  keeps it, so it is never free for long. TV-Store then installs through Vetro's tunnel: after the
  TV's own IP and `127.0.0.1:26101` it tries `127.0.0.1:26201`, then the TV's own IP on 26201, and
  keeps to the one that worked for the next installs. On an S95F (Tizen 9) the TV keeps one app out
  of another app's port on loopback (`EHOSTUNREACH`), so the way in is the TV's own IP, which Vetro
  only lets in with its "Allow SDB from the local network" switch on (0.3.25). Without it the install
  stops with `APP_HOLDS_SDB` and says to turn that switch on, instead of blaming Host PC IP. A phone
  or PC reaches the TV through the same switch.

  The sdb protocol cannot tell a phone or PC why its connection died, so through a relay every
  failure looks like "connection reset" (#58). The relay therefore works out what happened to each
  connection and keeps the last failure with a reason in words: `sdbd` not listening
  (`SDBD_DOWN`: Developer Mode off, or the TV needs a restart), `sdbd` taking the connection and
  closing it without a byte back (`SDBD_DROPPED`: Host PC IP is not `127.0.0.1`, or the TV was not
  restarted after setting it), `sdbd` never answering before the client gave up (`SDBD_SILENT`),
  another socket error (`SDBD_ERROR`), the allow list (`NOT_ALLOWED`) or the session cap (`BUSY`).
  It is in the log, under the switch on the Settings screen ("The last connection from 192.168.1.138
  at 10:32 failed: ..."), and any device in the network can read it at
  `http://<TV IP>:8077/relay` (`{ enabled, listening, port, sessions, served, failures,
  lastFailure: { at, client, code, reason } }`, no allow list), so Apps2Samsung can show the reason
  instead of the bare reset.

  The TV's `sdbd` takes one client at a time (seen on a 2019 Tizen 5.0 set, #73): while a phone or
  PC holds a session through the relay, an install started on the TV is dropped by `sdbd` the same
  silent way a wrong Host PC IP is. The service knows the relay's sessions, so that install stops
  with `SDB_BUSY` ("a phone or PC is connected to this TV through the relay") instead of blaming
  Host PC IP; close Apps2Samsung there, or wait, and install again.

  A phone that slept, changed network or had Apps2Samsung killed leaves its connection open on the
  TV without a word, and that used to keep the same phone out (`SDBD_BUSY`, naming its own
  address) until the 30 minute idle timeout. Since 0.3.52 a client that connects again replaces
  its own earlier connection once that one has been silent for 30 seconds; a connection that
  spoke more recently is an install or a command in flight and is left alone.

  Updating TV-Store itself through the relay works, with one visible hiccup (Apps2Samsung#1005):
  the installer stops the running TV-Store to replace it, and the relay is TV-Store's own service,
  so the phone, PC or `sdb` session loses its connection the moment the install starts and never
  sees "install completed". The install still lands. Open TV-Store again (or wait for the head to
  relaunch it), and the new version is there with the relay back on its port. Apps2Samsung is to
  say so up front and read the version from the TV afterwards instead of reporting a failure.
- **Back up or restore**: TV-Store's own data as one file on a phone or PC, for after a reset or a
  firmware update (#146). See [Backup and restore](backup.md).
- **Update apps automatically**: off by default (#154). On, TV-Store installs the updates for the
  apps on this TV by itself while it is open: what **Update all** would install, one app after
  another, without a sheet. The header says what is installing and a line at the bottom of the
  screen says how it went. It looks for as long as TV-Store is open (the catalog is read again
  every ten minutes), and starts only when the screen is free: no sheet open, nothing installing,
  nobody typing. While TV-Store is closed nothing runs, unless **Update while TV-Store is closed**
  is on (below). An app that needs a phone or PC, a
  certificate level the TV does not hold, its settings filled in, or a build picked by hand is
  left alone and keeps its **Update** under On the TV. A version is tried by itself once per start
  of TV-Store and three times in all (written down in `localStorage` under
  `a2s.tvstore.autotried`): an update that keeps failing is not tried again at every start, and a
  version that was installed is not tried again at all, so an app whose package says an older
  version than the catalog does is not installed without end. What did not land waits under On
  the TV, where **Update** still works and says why, until the catalog has a newer version.
  **Update** and **Update all** pressed while such an update runs are lined up behind it.
  **While TV-Store is closed** (#157, switched on by **Update while TV-Store is closed** below):
  the service can do the same round without the screen. Which build of an app is on the TV is something only the screen
  knows (the file TV-Store installed, the pinned builds, the certificate chosen per app, what the
  platform lists), so the screen hands the service a plan (`POST /auto/plan`, with its token,
  kept in `.a2s-auto.json`): one line per app it would update by itself, with the build and the
  version on the TV. Started with nothing asking it anything for a minute, the service reads the
  catalog and the TV's own list and installs the same build when its version is newer than the
  one the screen saw and the one the TV lists. It never picks a build, and anything else (the app
  left the TV or the catalog, the new version needs a phone or PC, the TV has a newer copy from
  elsewhere) is no update. An app that runs is left alone; where the TV does not say what runs,
  a round only goes in the first ten minutes after the TV started. One version is tried once per
  start and three times in all, as on the screen; a round that cannot run (no network yet, sdbd
  does not answer) is tried twice more, a minute apart, and then left for the next start; six
  hours pass between two looks. Nothing is shown: the log says what happened, and the screen
  says it once when it is opened (`auto.landed` on `GET /uploads`, cleared by `POST /auto/seen`).
  A request to the service during the wait means TV-Store is open, and the round is the
  screen's. The plan carries a third switch, "while closed", which is **Update while TV-Store is
  closed**; with it off no round runs. The service does not stop itself after a round: on newer
  TVs its process may not be its own, and how the screen gets a service back that let go of its
  port is not proven on a TV.
- **Update while TV-Store is closed (experiment)**: off by default (#158). On, and with
  **Update apps automatically** or **Update TV-Store automatically** on, the service looks for updates when the TV starts it, without
  anyone opening TV-Store, and installs them without a message (the round described above). For
  that `config.xml` asks the TV to start the service when the TV starts (`on-boot`). Whether a TV
  does so differs per model: some firmware drops the flag at install, and then this switch
  changes nothing and updates land while TV-Store is open, as before. The hint under the switch
  says which it is on this TV: "This TV last started TV-Store by itself on ..." or "This TV has
  not started TV-Store by itself yet." The service writes that time down when it starts within
  five minutes of the TV and nothing asks it anything for a minute (`boot` in `.a2s-auto.json`,
  `bootStart` on `/ping`). **To know:** on a TV that keeps `on-boot`, the service runs from the
  start of the TV on, with port 8077 open in the home network, also with every switch off. Before
  0.3.45 that was only so once TV-Store had been opened. Not tested on a TV: whether the network
  and `sdbd` can be reached that early, and whether the service sees which apps run, is what the
  log (`auto: ...`) tells.
- **Choose the apps**: a line right under **Update apps automatically** once that is on. It
  says which apps are updated by themselves and opens the list on a page of its own (RETURN goes
  back to Settings): **All**, **None**, and the apps from the catalog that are on this TV, each
  with its own switch. To start with it is All: every app TV-Store can update, also one that is
  installed later. With an app switched off, or after None, only the apps that are switched on
  are updated by themselves, and an app that is installed later stays off until it is switched
  on there. For someone who follows a few apps and wants only those to change without being
  asked. It does not need **Update while TV-Store is closed**, and it holds for both: an app
  that is not picked is not in the plan the service gets, and the service installs nothing that
  is not in the plan. **Update** and **Update all** under On the TV work for every app as
  before, and TV-Store itself goes by its own switch. Kept in the settings in `localStorage`
  (`autoUpdateChosen`: not All; `autoUpdateOnly`: the keys of the picked apps in the catalog),
  and it goes into a backup with the other settings.
- **Update TV-Store automatically**: off by default (#154). On, TV-Store installs its own update
  by itself when it is open and the catalog has a newer version: with its sheet, because TV-Store
  closes during the install. Open it again
  after a minute and it says whether the update landed. It goes before the apps' updates, which
  follow when TV-Store is open again, and it waits until the remote has rested for half a minute
  (right away when TV-Store was just opened). Once per version. Not for a copy
  Apps2Samsung installed under another package id. Off, nothing installs by itself:
  TV-Store asks when a newer version is out. On or off, a newer TV-Store in the catalog
  has an **Update** button under On the TV and on its page like any other app (since 0.3.49;
  before that only with the switch on). This switch took the place of
  **Let TV-Store update itself (experiment)** (#41, 0.3.21), which only gave that button; a TV
  where that one was on keeps the button, and nothing installs by itself there until this switch
  is turned on. 0.3.11 dropped updating itself on the theory
  that the installer stops the service driving the install so the update never lands, but nobody
  saw where it stopped (the log then lived in memory), and Apps2Samsung#1005 showed `sdbd`
  finishing an update of TV-Store after the service that sent it was stopped. The service installs
  its own package through `sdbd` only (never `wascmd`, which runs as its child) and never with
  "remove the old copy first". It signs with the certificate the running copy was installed with,
  read from that copy's own `author-signature.xml`, whatever the default or **Sign with** says:
  the installer stops TV-Store before it looks at the certificate, so a wrong one closes TV-Store
  and leaves the old version, and the usual "try the next certificate" never gets to run. When
  the TV holds no such certificate, the update is refused with TV-Store still open
  (`SELF_CERT_MISSING`): update from Apps2Samsung and arm again. Just before `0 vd_appinstall` it writes a marker to its data
  folder, which an update keeps. TV-Store then closes; open it again after a minute. The next
  start finds the marker, with the last log lines of the run that sent it on `/ping`
  (`selfUpdate: { from, to, at, certificate, lines }`) until it is put away
  (`POST /selfupdate/ack`): an update that landed is said in a line that shows for a few
  seconds, one that did not land in a question in the middle of the screen with **OK**. A newer
  TV-Store in the catalog is asked about the same way, once per start: **Update now** installs it
  (also with the switch off, since it is asked for), **Later** holds for that version. It is never part of **Update all**, and not offered for a copy
  Apps2Samsung installed under another package id. The question about an update that did not land adds the last log line
  and says to update from Apps2Samsung.

Below the switches, [**Signing certificates**](certificates.md#signing-certificates-in-settings) and **Sources**
([independent repositories](sources.md#settings-sources)) list what the TV holds.

The header counts what the switches hide ("12 apps · 3 hidden").
