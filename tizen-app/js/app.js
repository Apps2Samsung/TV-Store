/* TV-Store UI: the Apps2Samsung catalog on the TV, driven with the remote, installing through the
 * service (download, check the hash, sign, push, vd_appinstall). Option C, "Cinema", from the
 * design canvas (docs/design/C1..C6). ES5 on purpose: Tizen 3.0 ships Chromium 47.
 *
 * Screens: the store (C1), the app sheet (C2), installing (C3), done (C4), first run until a head
 * arms the TV (C5), On the TV (C6), and Settings in the same sheet.
 *
 * The list is built from the signed catalog the way the heads build theirs: the community bundle's
 * embedded catalog gives every package a name, description, category, group and variant, a
 * version and ids; the other providers (Jellyfin builds and such) are one app each with the
 * release's files as variants. Two kinds of app are filtered by Settings, remembered on the TV:
 *   - adult packages: left out until "Show adult (18+) apps" is on, which asks "I am 18 or older"
 *     first, as the phone does (#850); they carry an 18+ badge then;
 *   - packages the TV cannot install by itself, shown dimmed with "Phone or PC": packages that ask
 *     for settings before they install (`user_settings`), packages a head rewrites with its own
 *     injectors (TVapp channels, ImmiTV and Camera PiP server settings; known by file name, as in
 *     the heads' Packaging/ folder), root packages (`flags: ["root"]`, which afterwards need Host
 *     PC IP set to 127.0.0.1) and files without a hash in the catalog (the TV cannot check those).
 *
 * Another certificate (#44): an app installed from a phone or PC carries that device's author
 * certificate, and the TV only updates it with the same one. Arming hands over every profile the
 * phone or PC holds, and the service tries them in turn on a [118, -12]. Only when none is taken
 * does the install screen offer to remove the old copy and install again (0 vd_appuninstall first);
 * the app's settings on the TV go with it, so it is a choice.
 *
 * Public or Partner (#50): a phone or PC holds a Public profile and, when the user made one, a
 * Partner one, and arming hands both over. The service tells which is which (the Samsung CA that
 * issued the distributor certificate). An app the catalog marks cert_level: partner (SushyDev's
 * YouTube) carries a "Partner certificate" badge and is signed Partner by itself; when the TV
 * holds no Partner profile its Install button is off and the sheet says how to get one. When the
 * TV holds both, the sheet has "Sign with": Automatic (the default), Public or Partner, remembered
 * per package, for the apps the catalog does not know about. A file sent in by hand gets the same.
 *
 * Tizen version (#47): the catalog says what Tizen each file asks for (required_version). A build
 * this TV is too old for carries a "Needs Tizen X" badge, its card is dimmed, and its Install button
 * is off: the TV would refuse it with install failed[118, -19] (#44). The service checks the same
 * from the package itself before pushing, so a file sent in by hand is caught too.
 *
 * Pins (#29): the app sheet pins one build of an app to the top of the store, remembered on the TV.
 * A pinned card shows that build's own state (installed version, update waiting). For apps whose
 * builds share one package id the pin also tells TV-Store which build the TV has.
 *
 * Your own file (#30): a .wgt or .tpk sent from a phone or PC to http://<TV IP>:8077/upload waits
 * in the service until this screen shows it (who sent it, what it calls itself) and OK confirms
 * the install. Only this page can: it sends the token the service writes into the package's
 * private folder (wgt-private), which no other app on the TV can read.
 *
 * Independent repositories (#82): signed repositories a developer publishes, added in Apps2Samsung
 * (which can validate HTTPS; the TV cannot) and handed over with Send sources to TV, which calls
 * window.A2SStore.addSources here. Each one is checked by the service and confirmed on this screen
 * (name, domain, key fingerprint) before it is kept. Their apps sit next to the official catalog's
 * with the source on every card and sheet once there is more than one source, and a From row of
 * chips filters by source. An installed app belongs to the source it came from (the service
 * remembers it per package; none remembered is the official catalog): its updates come only from
 * there, and the same package from another source is a separate card whose install says it moves
 * the app. Settings, Sources lists them with their state, turns them off or removes them.
 * An app the official catalog says moved to its developer's own repository (moved_to: { url,
 * fingerprint }) gets a banner while it is installed, and its sheet a notice, both with Add source:
 * the same confirmation, with the key vouched for by the signed official catalog instead of
 * Apps2Samsung, after which the app's updates come from that repository.
 *
 * Navigation is spatial: every focusable element carries the class `f`, and an arrow key moves to
 * the nearest one in that direction (inside the sheet while it is open). Scrolling follows the
 * focus: a row of cards sideways, the page and the variant list vertically. On the TV page, right
 * from the list goes to the selected app's panel and left comes back (#29).
 * In an app's sheet, right from a variant goes to the buttons at the foot and left comes back to
 * that variant; only OK picks a variant (#185).
 */
(function () {
    'use strict';

    // ---- the texts in another language (docs/translations.md) ------------------------------------
    // English is here, in the code. A text goes through tr() with its English as the key, and comes
    // back in the TV's language when the language file has it, in English when not. The file is
    // lang/<code>.json in the repository; the service hands it over (published and signed, kept on
    // the TV, or as bundled), and the page keeps the last one in its storage so the next start is
    // in that language from the first screen. Only what is shown goes through here: never an id,
    // an action, an address or what the catalog says.
    //   tr('Cancel')                      a text
    //   tr('Update to v{0}', version)     a text with a value: {0}, {1}, in any order in a language
    //   tt(...)                           the same, escaped for HTML
    //   th('Open {0} on a PC', html)      the same, with values that are HTML already
    // What tr() returns is plain text. It is escaped where it goes into HTML, as every other text.
    var LANG_KEY = 'a2s.lang';
    var LANG = '', TEXTS = {}, LANG_STAMP = '';
    function langCode(tag) { var m = /^([a-z]{2,3})(?:[-_]|$)/.exec(String(tag || '').toLowerCase()); return m && m[1] !== 'en' ? m[1] : ''; }
    function takeTexts(t) {
        var out = {};
        if (t && typeof t === 'object') Object.keys(t).forEach(function (k) { if (typeof t[k] === 'string' && t[k] && !/[<>]/.test(t[k])) out[k] = t[k]; });
        return out;
    }
    // The language is the TV's own, unless Settings has one picked (Language): that one is kept
    // with the other settings and read here, before the first screen is drawn.
    var TV_LANG = langCode(window.navigator && (window.navigator.language || window.navigator.userLanguage));
    var LANG_PICK = '';
    (function () {
        try {
            var st = JSON.parse(window.localStorage.getItem('a2s.store.settings') || '{}');
            if (st && typeof st.language === 'string' && /^[a-z]{2,3}$/.test(st.language)) LANG_PICK = st.language;
        } catch (e) {}
    })();
    LANG = LANG_PICK ? langCode(LANG_PICK) : TV_LANG;
    (function () {
        try {
            var kept = JSON.parse(window.localStorage.getItem(LANG_KEY) || 'null');
            if (kept && kept.language === LANG && LANG) { TEXTS = takeTexts(kept.texts); LANG_STAMP = String(kept.stamp || ''); }
        } catch (e) {}
    })();
    function tr(s) {
        var t = Object.prototype.hasOwnProperty.call(TEXTS, s) ? TEXTS[s] : s, a = arguments;
        return a.length < 2 ? t : t.replace(/\{(\d)\}/g, function (m, i) { return +i + 1 < a.length ? String(a[+i + 1]) : m; });
    }
    function tt() { return esc(tr.apply(null, arguments)); }
    // A text with markup inside it: the text is translated and escaped, and each value is HTML that
    // the caller made (a link, an address in its own type), put in as it is.
    //   th('Scan with your phone, or open {0} on a computer in the same network.', '<span class="mono">' + esc(u) + '</span>')
    function th(s) {
        var a = arguments;
        return esc(tr(s)).replace(/\{(\d)\}/g, function (m, i) { return +i + 1 < a.length ? String(a[+i + 1]) : m; });
    }

    // Apps2Samsung writes this TV's own IP in here when it installs TV-Store: Tizen 10 may not route
    // a page's request to the service over loopback. When that address stops answering (the router
    // gave the TV another one, or TV-Store was updated without Apps2Samsung), startService tries the
    // TV's current IP and loopback too, and keeps whichever answers.
    var BASE = 'http://127.0.0.1:8077';
    var KOFI = 'https://ko-fi.com/patrickst';
    var VERSION = '0.3.88';
    var KEY = { LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13, RETURN: 10009, ESC: 27, BACK: 8, IME_DONE: 65376, IME_CANCEL: 65385 };

    // What the manifest providers are called; resolved.json carries only their ids.
    var PROVIDERS = {
        'jellyfin-tizen-builds': { name: 'Jellyfin', category: 'media', description: 'Jellyfin for Samsung TV, built from jellyfin-web. Pick the build for your server version; plain builds suit most sets, OblongIcon the newer launchers.' },
        'moonfin': { name: 'Moonfin', category: 'media', description: 'Jellyfin client with a different take on the UI.' },
        'litefin': { name: 'Litefin', category: 'media', description: 'A lighter Jellyfin client for Samsung TVs.' },
        'tizentube': { name: 'TizenTube', category: 'streaming', description: 'YouTube for Samsung TV with ad blocking and SponsorBlock, built on Cobalt.' },
        'jellyfin-avplay': { name: 'Jellyfin AVPlay', category: 'media', description: 'Jellyfin client using the TV’s AVPlay for hardware decoding.' },
        'jellyfin-avplay-smarthub': { name: 'Jellyfin AVPlay (Smart Hub)', category: 'media', description: 'Jellyfin AVPlay build with Smart Hub preview rows.' },
        'jellyfin-legacy': { name: 'Jellyfin (legacy builds)', category: 'media', description: 'Older Jellyfin builds for servers on 10.8 to 10.10 and for older sets.' }
    };
    // The categories: the community catalog says which there are, in which order, what they are
    // called and their tile colour (its "categories" and "category_colors"), so one can be added,
    // renamed or dropped there without a TV-Store release. These are the fallback for a catalog
    // that says nothing, and the colours for one that names no colour for a category it knows.
    var CATEGORY_ORDER = ['media', 'iptv', 'streaming', 'games', 'casting', 'home', 'tools', 'other'];
    var CATEGORY_NAMES = { media: 'Media servers & players', iptv: 'IPTV & Live TV', streaming: 'Streaming', games: 'Games & emulators', casting: 'Casting & cameras', home: 'Home screens & ambient', tools: 'Tools & system', other: 'Other' };
    var CATEGORY_COLORS = { media: '#2B59FF', iptv: '#E8590C', streaming: '#D6336C', games: '#7048E8', casting: '#0CA678', home: '#1098AD', tools: '#5C677D', other: '#868E96' };
    var PALETTE = ['#2B59FF', '#E8590C', '#D6336C', '#7048E8', '#0CA678', '#5C677D', '#868E96'];
    var HEAD_ONLY = /tvapp|immitv|camerapip|camera-pip/i;   // the heads' injectors, keyed by file name
    var NO_HASH = 'has no published hash, so the TV cannot check the download';

    var $ = function (id) { return document.getElementById(id); };
    var appEl = $('app'), pageEl = $('page'), sheetEl = $('sheet'), popEl = $('pop'), searchEl = $('search');
    // The texts that stand in index.html: put there again whenever the language changes.
    function staticTexts() {
        $('navStoreLabel').textContent = tr('Store');
        $('navTvLabel').textContent = tr('On the TV');
        searchEl.setAttribute('placeholder', tr('Search apps'));
        searchEl.setAttribute('aria-label', tr('Search apps'));
        $('gear').setAttribute('aria-label', tr('Settings'));
        $('footMove').textContent = ' ' + tr('move');
        $('footOpen').textContent = ' ' + tr('open');
        $('footBack').textContent = ' ' + tr('back');
        fitFoot();
    }
    // The footer is one row (#231): when a language's hints and the TV's name and address do not
    // fit on it, a hint goes. First how to move, which the arrows say by themselves, then what OK
    // does; how to go back always stays. Measured on the right-hand part, which gives way and ends
    // in an ellipsis for as long as the row is too full.
    function fitFoot() {
        var dev = $('dev'), hints = [$('footMove'), $('footOpen')], i;
        for (i = 0; i < hints.length; i++) if (hints[i].parentNode) hints[i].parentNode.style.display = '';
        for (i = 0; i < hints.length && dev.scrollWidth > dev.clientWidth; i++) if (hints[i].parentNode) hints[i].parentNode.style.display = 'none';
    }
    if (LANG) staticTexts();

    // ---- state ------------------------------------------------------------------------------------
    var catalogApps = [];      // every app in the catalog, before the Settings filters
    var apps = [];             // what the Settings let through
    var installed = {};        // packageId -> version, from the platform
    var appIds = {};           // application ids the platform lists, exact case
    var platformApps = [];     // every app the platform lists: { id, pkg, name, version, icon }, for the apps the TV's own list leaves out
    var tvNames = {};          // packageId -> the names its apps have on the TV, for the service's rename check (#84)
    var tvIcons = {};          // application id -> its icon on the TV as a file: address, from the platform (#126)
    // Another app's package id (#84): download URL -> the id a rename gives that file, from the
    // service's /pkgids. Apps2Samsung derives the same one, so an app either of them renamed is found.
    var pkgIds = {};
    // What a head said is under a package id on this TV (Apps2Samsung#1301): package id -> { id: the
    // id derived for the catalog file that is really there, version }, from /pkgids too. The original
    // of an app can sit under the id derived for a fork's file; only the head that put it there knows.
    var told = {};
    // Which file TV-Store installed per package id. Variants of one app often share the package id
    // and the version (all six Litefin builds are LitefinApp 2.0.30, #17), so the TV alone cannot
    // say which one it has.
    var VARIANTS_KEY = 'a2s.tvstore.variants';
    var installedFile = (function () { try { return JSON.parse(window.localStorage.getItem(VARIANTS_KEY)) || {}; } catch (e) { return {}; } })();
    function rememberVariant(v, pkg) {
        pkg = pkg || v.packageId;
        if (!pkg) return;
        installedFile[pkg] = v.file;
        try { window.localStorage.setItem(VARIANTS_KEY, JSON.stringify(installedFile)); } catch (e) {}
        handPage();
    }
    // The jellyfin-web version TV-Store installed per package id (#124): { key, file, web }. Every
    // Jellyfin build declares 0.1.0, the wrapper's own version, so the TV cannot tell a 12.4 from a
    // 12.5; the catalog's web_version can, and only for a build TV-Store installed itself is the
    // one on the TV known. `key` is the app it belongs to: the Jellyfin apps share one package id.
    var WEB_KEY = 'a2s.tvstore.webversions';
    var installedWeb = (function () { try { var w = JSON.parse(window.localStorage.getItem(WEB_KEY)); return w && typeof w === 'object' && !Array.isArray(w) ? w : {}; } catch (e) { return {}; } })();
    function saveWeb() { try { window.localStorage.setItem(WEB_KEY, JSON.stringify(installedWeb)); } catch (e) {} handPage(); }
    // After an install from here: what went on the TV under pkg. A build without a web_version
    // takes the record away, since it replaced whatever the record was about.
    function rememberWeb(x, v, pkg) {
        if (!pkg) return;
        if (v.webVersion && !v.upload) installedWeb[pkg] = { key: x.key, file: v.file, web: v.webVersion };
        else if (installedWeb.hasOwnProperty(pkg)) delete installedWeb[pkg];
        else return;
        saveWeb();
    }
    // Which catalog app TV-Store installed per package id (Apps2Samsung#1252): packageId -> the app's
    // key. Two apps can share a package id and even the file name: TizenTube itself and the group of
    // its forks both ship TizenTubeCobalt.wgt as xvvl3S1TT1, so neither the TV nor the file that was
    // written down says whose copy it is. A file sent from a phone or PC takes the record away.
    var APPS_KEY = 'a2s.tvstore.apps';
    var installedApp = (function () { try { var w = JSON.parse(window.localStorage.getItem(APPS_KEY)); return w && typeof w === 'object' && !Array.isArray(w) ? w : {}; } catch (e) { return {}; } })();
    function saveApps() { try { window.localStorage.setItem(APPS_KEY, JSON.stringify(installedApp)); } catch (e) {} handPage(); }
    function rememberApp(x, v, pkg) {
        if (!pkg) return;
        if (!v.upload) installedApp[pkg] = x.key;
        else if (installedApp.hasOwnProperty(pkg)) delete installedApp[pkg];
        else return;
        saveApps();
    }
    // The record of package pkg when it is about app x, else null.
    function webRecord(x, pkg) {
        var r = installedWeb.hasOwnProperty(pkg) ? installedWeb[pkg] : null;
        return r && r.key === x.key && typeof r.web === 'string' && r.web ? r : null;
    }
    // A package that left the TV takes its record along: what comes back under that id may be
    // another build, from a phone or PC.
    function pruneWeb(map) {
        var gone = Object.keys(installedWeb).filter(function (p) { return !map.hasOwnProperty(p); });
        var goneApps = Object.keys(installedApp).filter(function (p) { return !map.hasOwnProperty(p); });
        gone.forEach(function (p) { delete installedWeb[p]; });
        goneApps.forEach(function (p) { delete installedApp[p]; });
        if (gone.length) saveWeb();
        if (goneApps.length) saveApps();
    }
    // Sign with (#50): packageId -> 'public' | 'partner', only when chosen by hand; Automatic is no entry.
    var CERT_CHOICE_KEY = 'a2s.tvstore.certchoice';
    var certChoice = (function () { try { return JSON.parse(window.localStorage.getItem(CERT_CHOICE_KEY)) || {}; } catch (e) { return {}; } })();
    function chooseCert(v, level) {
        var k = v.packageId || v.file; if (!k) return;
        if (level === 'public' || level === 'partner') certChoice[k] = level; else delete certChoice[k];
        try { window.localStorage.setItem(CERT_CHOICE_KEY, JSON.stringify(certChoice)); } catch (e) {}
        handPage();
    }
    function certChoiceOf(v) { var c = certChoice[v.packageId || v.file]; return c === 'public' || c === 'partner' ? c : ''; }
    // The levels this TV holds, from the service: { public, partner }. A chain from elsewhere counts as public.
    function levelsHeld() {
        // An installer on this TV that signs itself (#215) takes every install: its levels are the TV's.
        if (iplugSigns()) { var il = iplug().levels || []; return { public: il.indexOf('public') >= 0, partner: il.indexOf('partner') >= 0 }; }
        var out = { public: false, partner: false };
        ((ready && ready.certificates) || []).forEach(function (c) { if (c.level === 'partner') out.partner = true; else out.public = true; });
        if (!ready || !ready.certificates) out.public = armed();   // an older service: one level, taken as public
        return out;
    }
    // What an install of v signs with, as the sheet says it: the choice, else what the catalog or
    // the TV decides; with `auto` what Automatic would do, the choice set aside.
    function signPlan(v, auto) {
        var held = levelsHeld(), choice = auto ? '' : certChoiceOf(v);
        if (choice) return { level: choice, by: 'chosen', missing: !held[choice] };
        if (v.certLevel === 'partner') return { level: 'partner', by: 'catalog', missing: !held.partner };
        // An app TV-Store signed before is signed with that profile first, whatever the manifest asks
        // (the service's wantedLevel(); /ping lists them as remembered).
        var rem = ready && ready.remembered && v.packageId && ready.remembered[tvPkg(v)];
        if (rem) { var rl = rem.level === 'partner' ? 'partner' : 'public'; if (held[rl]) return { level: rl, by: 'remembered', name: rem.name, missing: false }; }   // an unknown chain serves as Public, as in certs.js
        if (v.manifestPartner && held.partner) return { level: 'partner', by: 'manifest', missing: false };
        return { level: held.public ? 'public' : 'partner', by: 'auto', missing: false };
    }
    function levelName(l) { return l === 'partner' ? 'Partner' : 'Public'; }
    var PARTNER_HOW = 'In Apps2Samsung on your phone or PC, set the signing certificate to Partner in Settings and install any app once, so it creates one; then press Arm TV-Store again. Both certificates come along.';

    // Pinned builds (#29): [{ key, file }], one entry per build, in the order they were pinned. The
    // file names the build, so a catalog that reorders variants keeps the pin on the same one.
    var PINS_KEY = 'a2s.tvstore.pins';
    var pins = (function () {
        try { var p = JSON.parse(window.localStorage.getItem(PINS_KEY)); return Array.isArray(p) ? p.filter(function (e) { return e && e.key && e.file; }) : []; }
        catch (e) { return []; }
    })();
    function savePins() { try { window.localStorage.setItem(PINS_KEY, JSON.stringify(pins)); } catch (e) {} handPage(); }
    function pinAt(x, i) { var f = x.variants[i].file; for (var n = 0; n < pins.length; n++) if (pins[n].key === x.key && pins[n].file === f) return n; return -1; }
    function isPinned(x, i) { return pinAt(x, i) >= 0; }
    function togglePin(x, i) {
        var n = pinAt(x, i);
        if (n >= 0) pins.splice(n, 1); else pins.push({ key: x.key, file: x.variants[i].file });
        savePins();
    }
    // Vetro (#102), a TV manager for rooted sets: while it is on the TV it leads the Pinned row, and OK
    // there opens it. It cannot be unpinned; it leaves the row when it leaves the TV. Its own
    // "Get apps" opens TV-Store the other way round.
    var VETRO_PKG = 'vetrotvapp', VETRO_APP = 'vetrotvapp.app';
    function vetroOnTv() { return installed.hasOwnProperty(VETRO_PKG); }
    function vetroCard() {
        return '<div class="card f vetro" tabindex="0" data-k="card:vetro" data-act="vetro">'
            + '<div class="tile s68" style="background:#7C3AED"><span class="lt">V</span></div>'
            + '<div class="nm">Vetro</div><div class="mt">' + tt('Opens Vetro') + '</div><div class="badges">' + badge('b-root', tr('Needs root')) + '</div></div>';
    }

    // ---- plugins (#206) ------------------------------------------------------------------------
    // A plugin is a space of its own in the store, described by its maker in one JSON file (the
    // service's plugins.js has the format; the service fetches and checks it). It is not a category
    // among the others: it has a card in the Hubs row, and behind that card a space in the plugin's
    // own colours with what the catalog lists under the plugin's category. The space is that
    // category opened (chip), so RETURN and the lines of cards work as for any category. Nothing
    // about any one plugin is written here: the space that 0.3.56 had built in is now its maker's file.
    //   - one the catalog lists is on until turned off in Settings, Plugins; off takes its card, its
    //     space and its apps out of the store;
    //   - one added by address (a phone's page, or Apps2Samsung) is asked about here first, and off
    //     until the person says yes; off, it changes nothing;
    //   - no apps in its category: no card. A file that does not load or does not check: no plugin,
    //     and the store is as if there were none.
    // A plugin's script never runs in this page. It gets a frame of its own in the space (sandboxed,
    // without network, see plugFrameDoc) and messages are all that pass.
    var PLUGS_KEY = 'a2s.store.plugins';
    var PLUG_ID = /^[a-z0-9][a-z0-9-]{1,31}$/, PLUG_COLOR = /^#[0-9A-Fa-f]{6}$/;
    var PLUG_COLORS = ['ground', 'panel', 'panelFocus', 'accent', 'accentStrong', 'text', 'body', 'muted', 'markGround'];
    // What the service sent, once more held against the form it must have: its id and its colours
    // end up in class names and a style sheet. One that does not fit is a plugin that did not load.
    function plugChecked(list) {
        return (Array.isArray(list) ? list : []).filter(function (e) { return e && typeof e === 'object' && PLUG_ID.test(String(e.id)); }).map(function (e) {
            var d = e.plugin, ok = d && typeof d === 'object' && d.id === e.id && PLUG_ID.test(String(d.category)) && typeof d.name === 'string' && d.name && d.colors
                && PLUG_COLORS.every(function (k) { return PLUG_COLOR.test(String(d.colors[k])); });
            return { id: e.id, url: String(e.url || ''), domain: String(e.domain || ''), from: e.from === 'catalog' ? 'catalog' : 'user', on: e.on === true, plugin: ok ? d : null,
                     script: ok && typeof e.script === 'string' ? e.script : null, hasScript: e.hasScript === true, error: e.error ? String(e.error) : ok || !d ? null : tr('its file does not have the form of a plugin') };
        });
    }
    // The last list is kept (without the scripts), so the store opens with its plugins in place
    // before the service has fetched them again.
    var plugs = (function () { try { return plugChecked(JSON.parse(window.localStorage.getItem(PLUGS_KEY))); } catch (e) { return []; } })();
    function usePlugs(list) {
        plugs = plugChecked(list);
        try { window.localStorage.setItem(PLUGS_KEY, JSON.stringify(plugs.map(function (e) { var c = {}; for (var k in e) if (k !== 'script') c[k] = e[k]; return c; }))); } catch (x) {}
        plugStyle();
        // The store without or with a plugin's apps, and the space left when its plugin is gone.
        if (chip !== 'all' && !plugOfCat(chip) && plugHides(chip)) { chip = 'all'; chipFrom = null; }
        apps = visible(catalogApps);
    }
    var plugSel = null, plugBusy = false, plugError = null, plugAsk = null;   // Settings, Plugins: the open row, a change under way, what went wrong, the id whose turning on waits for a yes
    var plugOffers = [], plugOffer = null;   // plugins sent by address still to confirm: [{ url, done }], and the one the sheet shows
    var plugInside = false;                  // the remote is inside a plugin's frame: its keys go there
    var plugFrame = null, plugFrameOf = null, plugFrameTall = 0;
    // The plugins that are on and loaded; of two that name one category the first has it.
    function plugsOn() { var seen = {}; return plugs.filter(function (e) { if (!e.on || !e.plugin || seen[e.plugin.category]) return false; seen[e.plugin.category] = true; return true; }); }
    function plugOfCat(c) { var l = plugsOn(); for (var i = 0; i < l.length; i++) if (l[i].plugin.category === c) return l[i]; return null; }
    // A plugin of the catalog that is turned off takes its apps out of the store. One added by
    // address does not: turned off it changes nothing, or it could hide a category it only names.
    function plugHides(c) { return plugs.some(function (e) { return e.from === 'catalog' && !e.on && e.plugin && e.plugin.category === c; }); }
    function plugApps(e) { return apps.filter(function (x) { return x.category === e.plugin.category; }); }
    function spacePlug() { return view === 'install' && !query && chip !== 'all' ? plugOfCat(chip) : null; }
    function spaceClass() { var e = spacePlug(); return e ? ' plug plug-' + e.id : ''; }
    function unplug(cls) { return cls.replace(/ plug(-[a-z0-9-]+)?(?![\w-])/g, ''); }
    function rgba(hex, a) { return 'rgba(' + parseInt(hex.slice(1, 3), 16) + ',' + parseInt(hex.slice(3, 5), 16) + ',' + parseInt(hex.slice(5, 7), 16) + ',' + a + ')'; }
    // The colours of every plugin that is on, as rules for its card (.card.plug-<id>) and its space
    // (.app.plug-<id>). Written out as rules: the TVs TV-Store runs on know no CSS variables.
    function plugCss() {
        return plugsOn().map(function (e) {
            var c = e.plugin.colors, k = '.card.plug-' + e.id, a = '.app.plug-' + e.id;
            return k + '{background:' + c.ground + ';box-shadow:inset 0 0 0 2px ' + rgba(c.accent, 0.45) + '}'
                + k + ':focus{background:' + c.panel + '}'
                + k + ' .plugmark,' + a + ' .plugmark{background:' + c.markGround + ';color:' + c.accent + '}'
                + k + ' .b-plug,' + a + ' .b-plug{background:' + rgba(c.accent, 0.18) + ';color:' + c.accent + '}'
                + a + '{background:' + c.ground + '}'
                + a + ' .greet h1{color:' + c.text + '}'
                + a + ' .greet p{color:' + c.body + '}'
                + a + ' .greet .plugrt{color:' + c.accent + '}'
                + a + ' .plugtag,' + a + ' .shead .t,' + a + ' .card .mt{color:' + c.muted + '}'
                + a + ' .card{background:' + c.panel + ';color:' + c.text + '}'
                + a + ' .card:focus{background:' + c.panelFocus + ';box-shadow:inset 0 0 0 4px ' + c.accent + '}'
                + a + ' .chip{background:' + c.panel + ';color:' + c.text + '}'
                + a + ' .chip:focus,' + a + ' .link:focus,' + a + ' .pillbtn:focus,' + a + ' .search:focus,' + a + ' .plugview:focus{box-shadow:inset 0 0 0 3px ' + c.accent + '}'
                + a + ' .plugview.inside{box-shadow:inset 0 0 0 5px ' + c.accent + '}'
                + a + ' .btn.primary{background:' + c.accentStrong + ';color:' + c.text + '}'
                + a + ' .btn.primary:focus{background:' + c.accent + '}'
                + a + ' .btn:focus{box-shadow:0 0 0 4px ' + rgba(c.accent, 0.55) + '}';
        }).join('\n');
    }
    function plugStyle() { var el = $('plugstyle'); if (el) el.textContent = plugCss(); }
    function plugMark(e, px) {
        px = px || 68;
        return '<div class="tile plugmark" style="width:' + px + 'px;height:' + px + 'px;border-radius:' + Math.round(px * 0.235) + 'px;font-size:' + Math.round(px * (e.plugin.mark.length > 2 ? 0.38 : 0.5)) + 'px">' + esc(e.plugin.mark) + '</div>';
    }
    function plugCard(e, n) {
        var d = e.plugin;
        return '<div class="card f plug plug-' + e.id + '" tabindex="0" data-k="hub:' + e.id + '" data-chip="' + esc(d.category) + '">'
            + plugMark(e)
            + '<div class="nm">' + esc(d.name) + '</div><div class="mt">' + esc((d.tagline ? d.tagline + ' \u00b7 ' : '') + tr(n === 1 ? '{0} app' : '{0} apps', n)) + '</div><div class="badges">'
            + (d.badge ? badge('b-plug', d.badge) : '') + (e.from === 'user' ? badge('b-warn', tr('Added by you')) : '') + '</div></div>';
    }
    // What the space says in place of the greeting: whose it is, in the maker's words, and whether
    // the package its apps need (the plugin's "runtime") is on this TV.
    function plugGreet(e) {
        var d = e.plugin, rt = d.runtime, has = rt && installed.hasOwnProperty(rt.packageId);
        return '<div class="plugtag">' + tt('in Apps2Samsung TV-Store') + '</div><h1>' + esc(d.name) + '</h1>'
            + (d.description ? '<p>' + esc(d.description) + '</p>' : '')
            + (rt ? '<p class="plugrt">' + esc(rt.name + ': ' + (has ? (installed[rt.packageId] ? tr('on this TV, version {0}', installed[rt.packageId]) : tr('on this TV')) : rt.missing || tr('not on this TV yet.'))) + '</p>' : '');
    }
    // ---- a plugin's own code -------------------------------------------------------------------
    // The frame's whole document. The script is the plugin's; the rest is TV-Store's:
    //   - sandbox="allow-scripts" (set on the element): no access to this page, its storage or cookies;
    //   - the policy below: no network at all from inside (the service on this TV included), only
    //     inline script and style, and pictures over https;
    //   - TVStore, the only way out: messages to this page, which decides what each one may do.
    // The script hears 'init' ({ plugin, apps, runtime, tv }), 'key' ({ key }) while the remote is
    // inside the frame, and 'focus' ({ on }); it may say open(appKey), height(px) and leave().
    function plugFrameDoc(e) {
        var c = e.plugin.colors;
        return '<!DOCTYPE html><html><head><meta charset="utf-8">'
            + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src https: data:">'
            + '<style>html,body{margin:0;padding:0;overflow:hidden;background:' + c.ground + ';color:' + c.text + ';font-family:"SamsungOne","Tizen Sans",Inter,"Segoe UI",Roboto,Arial,sans-serif;font-size:20px}</style></head><body>'
            + '<script>(function(){var on={};function say(m){m.a2s=1;parent.postMessage(m,"*")}'
            + 'window.TVStore={on:function(t,f){(on[t]=on[t]||[]).push(f)},open:function(k){say({type:"open",app:String(k)})},height:function(px){say({type:"height",px:Number(px)})},leave:function(){say({type:"leave"})}};'
            + 'window.addEventListener("message",function(e){var d=e.data;if(e.source!==parent||!d||d.a2s!==1)return;(on[d.type]||[]).forEach(function(f){try{f(d)}catch(x){}})});'
            + 'window.addEventListener("load",function(){say({type:"ready"})})})();<\/script>'
            + '<script>' + String(e.script).replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--') + '<\/script></body></html>';
    }
    function plugSay(m) { m.a2s = 1; try { if (plugFrame && plugFrame.contentWindow) plugFrame.contentWindow.postMessage(m, '*'); } catch (x) {} }
    // What a script gets to know: its own plugin, the apps of its category with what the store
    // shows of them, the runtime line, and the TV's Tizen version. Nothing about other apps on the
    // TV, the certificates or the settings.
    function plugInit(e) {
        var rt = e.plugin.runtime;
        return { type: 'init', plugin: { id: e.id, name: e.plugin.name, colors: e.plugin.colors }, tv: { tizen: tvTizen || null },
                 runtime: rt ? { packageId: rt.packageId, installed: installed.hasOwnProperty(rt.packageId), version: installed[rt.packageId] || null } : null,
                 apps: plugApps(e).map(function (x) { var st = state(x); return { key: x.key, name: x.name, description: x.description || '', installed: !!st.installed, update: !!st.update }; }) };
    }
    // Puts the frame of the open space into its place (after the page was written), or takes the
    // last one away. A page written anew starts the script anew.
    function plugMount() {
        var e = spacePlug();
        if (!e || !e.script) { plugFrame = null; plugFrameOf = null; plugInside = false; return; }
        var box = $('plugview');
        if (!box || !document.createElement) return;
        var f = document.createElement('iframe');
        f.setAttribute('sandbox', 'allow-scripts'); f.setAttribute('scrolling', 'no'); f.setAttribute('tabindex', '-1');
        f.className = 'plugframe'; f.srcdoc = plugFrameDoc(e);
        box.innerHTML = ''; box.appendChild(f);
        plugFrame = f; plugFrameOf = e.id; plugInside = false;
    }
    // A message from a frame: only the open space's own frame is heard, and each word does one thing.
    function plugHear(ev) {
        var d = ev && ev.data, e = spacePlug();
        if (!d || d.a2s !== 1 || !e || !plugFrame || plugFrameOf !== e.id || ev.source !== plugFrame.contentWindow) return;
        if (d.type === 'ready') { plugSay(plugInit(e)); return; }
        if (d.type === 'height') {
            var px = Math.max(60, Math.min(420, Math.round(Number(d.px)) || 0)), box = $('plugview');
            if (px !== plugFrameTall && box) { plugFrameTall = px; box.style.height = px + 'px'; fitRows(); }
            return;
        }
        if (d.type === 'leave') { plugLeave(); return; }
        // Open an app's page: only one of this space's own apps, and only while nothing else is
        // open. Installing stays with the person, on that page.
        if (d.type === 'open' && !sheet && !popup) {
            var x = byKey(String(d.app));
            if (x && x.category === e.plugin.category && apps.indexOf(x) >= 0) { plugLeave(); openApp(x); }
        }
    }
    function plugEnter() { if (!plugFrame) return; plugInside = true; var b = $('plugview'); if (b) b.className = 'plugview f inside'; plugSay({ type: 'focus', on: true }); }
    function plugLeave() { if (!plugInside) return; plugInside = false; var b = $('plugview'); if (b) b.className = 'plugview f'; plugSay({ type: 'focus', on: false }); }
    window.addEventListener('message', plugHear);
    plugStyle();

    // Settings, Plugins: one row per plugin this TV knows, with where it comes from, and OK on a row
    // for its switch. One that is not from the catalog is asked about before it is turned on.
    function plugRow() {
        var on = plugsOn().length, n = plugs.length;
        return '<div class="opt f" tabindex="0" data-k="plugopen" data-act="plugopen"><div class="ot"><div class="ont">' + tt("Plugins") + '</div><div class="oh">'
            + esc(tr('A plugin adds a space of its own to the store, looked after by its maker.') + ' ' + (n ? tr('{0} of {1} on.', on, n) : tr('None on this TV yet.')) + (iplug() ? ' ' + tr(iplugOn() ? 'An installer on this TV, {0}, is on.' : 'An installer on this TV, {0}, is off.', iplug().name) : '') + ' ' + tr('OK opens the list.')) + '</div></div></div>';
    }
    // ---- an installer on this TV (#215): the second kind of plugin -------------------------------
    // A program on the TV itself that answers the service on a socket (the service's
    // installerplugin.js has the protocol). It is listed under the plugins, off until it is turned
    // on here, and asked about first: while it is on, installs go to it.
    var IPLUG_KEY = '@installer';   // its row's key among the plugins; no plugin id has an @
    // The hint of an "update automatically" switch: its own, or why it waits while an installer that asks is on.
    function iplugWaits(hint) { return iplugAsks() ? tr('Waits while {0} is on: it asks here before every install, so nothing is installed by itself. The switch keeps its setting for when that installer is off.', iplug().name) : hint; }
    function iplugDoes(i) {
        var m = i.methods || [], out = [tr(m.indexOf('uninstall') >= 0 ? 'install the apps you pick in TV-Store, and remove the ones you remove' : 'install the apps you pick in TV-Store')], lv = (i.levels || []).map(levelName);
        out.push(i.signs ? tr('sign them with its own certificate ({0}), so this TV needs none from Apps2Samsung', lv.length === 2 ? tr('{0} and {1}', lv[0], lv[1]) : lv.join(' and ')) : tr('take them signed by TV-Store, with the certificates this TV was armed with'));
        if ((i.types || []).indexOf('apk') >= 0) out.push(tr('install Android apps (.apk) that you send to this TV'));
        if (i.prompts) out.push(tr('ask on this TV before every install, so automatic updates wait'));
        if (m.indexOf('list') >= 0) out.push(tr('say which apps are on this TV, for the On the TV page'));
        return out;
    }
    var IPLUG_KEEPS = ['what the store shows and where its apps come from', 'the check of every download against the signed catalog', 'your other settings and plugins'];
    function iplugRowHtml() {
        var i = iplug(), st = ready && ready.installerPlugin;
        if (!i) {
            // Something listens there that TV-Store cannot use: said, for whoever is making one.
            if (!st || !st.error) return '';
            return '<div class="vhead"><span class="t">' + tt("Installer on this TV") + '</span></div><div class="opts crts"><div class="opt crt"><div class="ot"><div class="ont">' + tt('Not usable') + badge('b-warn', tr('Not loading')) + '</div><div class="oh bad">' + esc(st.error) + '</div></div></div></div>';
        }
        var sel = plugSel === IPLUG_KEY;
        var h = '<div class="vhead"><span class="t">' + tt("Installer on this TV") + '</span></div><div class="opts crts">'
            + '<div class="opt crt f' + (sel ? ' sel' : '') + '" tabindex="0" data-k="plugrow:' + IPLUG_KEY + '" data-plugrow="' + IPLUG_KEY + '"><div class="ot">'
            + '<div class="ont">' + esc(i.name) + badge('b-root', tr('A program on this TV')) + '</div>'
            + '<div class="oh">' + esc((i.by ? tr('by {0}', i.by) + ' \u00b7 ' : '') + (i.version ? tr('version {0}', i.version) + ' \u00b7 ' : '') + tr('not from the catalog')) + '</div>'
            + '<div class="oh">' + esc(i.about || tr(i.signs ? 'Signs and installs apps itself.' : 'Installs the apps TV-Store signs.')) + '</div></div>'
            + '<span class="sw' + (i.on ? ' on' : '') + '"><i></i></span></div>';
        if (sel) h += '<div class="crtact"><div class="btns"><button class="btn grow f" data-k="plugtoggle" data-act="plugtoggle"' + (plugBusy ? ' disabled' : '') + '>' + (i.on ? tt('Turn off') : tt('Turn on')) + '</button></div></div>';
        return h + '</div>';
    }
    function iplugAskHtml() {
        var i = iplug();
        function ul(l) { return '<div class="sdesc all">' + l.map(function (t) { return '\u2022 ' + esc(t); }).join('<br>') + '</div>'; }
        return '<div class="sbody vscroll"><div class="table kv"><div class="trow"><span class="k">' + tt("Installer") + '</span><span class="v">' + esc(i.name + (i.by ? ', ' + tr('by {0}', i.by) : '') + (i.version ? ' \u00b7 ' + tr('version {0}', i.version) : '')) + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Where") + '</span><span class="v mono">' + esc(i.socket || tr('on this TV')) + '</span></div></div>'
            + '<div class="notice">' + tt('This is a program that runs on this TV itself. It is not part of TV-Store and not from the TV-Store catalog, and nobody at TV-Store has looked at it. Only turn it on when you put it on this TV yourself.') + '</div>'
            + '<div class="vhead"><span class="t">' + tt("While it is on, it will") + '</span></div>' + ul(iplugDoes(i))
            + '<div class="vhead"><span class="t">' + tt("It does not change") + '</span></div>' + ul(IPLUG_KEEPS.map(function (t) { return tr(t); })) + '</div>'
            + '<div class="sfoot"><div class="btns"><button class="btn grow f" data-k="plugaskno" data-act="plugaskno" data-default>' + tt("Leave it off") + '</button>'
            + '<button class="btn primary f" data-k="plugaskyes" data-act="plugaskyes"' + (plugBusy ? ' disabled' : '') + '>' + tt("Turn it on") + '</button></div><div class="hint">' + tt("RETURN leaves it off.") + '</div></div>';
    }
    // Its switch, with the page's token. The answer is the service's new word on it, and with it
    // whether this TV is armed: the store is drawn again when that changed.
    function iplugSwitch(on) {
        if (plugBusy) return;
        plugBusy = true; plugError = null; renderSheet();
        withUploadToken(function () {
            xhr('POST', '/plugins/installer', { enabled: on, token: uploadToken }, function (err, res) {
                plugBusy = false; plugAsk = null;
                var was = armed();
                if (res && res.installerPlugin && ready) ready.installerPlugin = res.installerPlugin;
                if (err || !res || !res.ok) plugError = tr(on ? 'Could not turn the installer on: {0}' : 'Could not turn the installer off: {0}', err ? err.message : (res && res.error) || tr('no answer from the service'));
                if (armed() !== was) { storeHtml = null; if (!loading) renderPage(); renderFoot(); renderHeader(); }
                if (sheet && sheet.mode === 'plugins') { renderSheet(); focusKey('plugtoggle') || focusKey('plugrow:' + IPLUG_KEY) || focusFirst(); }
            }, null, 30000);
        });
    }
    var PLUG_CODE_CAN = ['draw inside its own space', 'see the apps of its own space and whether they are on this TV', 'open the page of one of those apps, where you still press Install'];
    var PLUG_CODE_CANNOT = ['install or remove anything', 'read your certificates, your settings or the other apps', 'reach the network or change the rest of TV-Store'];
    function plugCodeHtml() {
        function ul(l) { return '<div class="sdesc">' + l.map(function (t) { return '\u2022 ' + esc(t); }).join('<br>') + '</div>'; }
        return '<div class="vhead"><span class="t">' + tt("It brings its own code. That code can") + '</span></div>' + ul(PLUG_CODE_CAN.map(function (t) { return tr(t); }))
            + '<div class="vhead"><span class="t">' + tt("It cannot") + '</span></div>' + ul(PLUG_CODE_CANNOT.map(function (t) { return tr(t); }));
    }
    function pluginsHtml() {
        var h = '<div class="shd"><div><div class="nm">' + tt("Plugins") + '</div><div class="mt">' + esc(plugs.length ? tr('{0} of {1} on', plugsOn().length, plugs.length) : tr('None on this TV')) + '</div></div></div>';
        if (plugAsk === IPLUG_KEY && iplug()) return '<div class="shd"><div><div class="nm">' + esc(iplug().name) + '</div><div class="mt">' + tt("An installer on this TV") + '</div></div></div>' + iplugAskHtml();
        var ask = plugAsk && plugs.filter(function (e) { return e.id === plugAsk; })[0];
        if (ask && ask.plugin) {
            // Turning on a plugin that the catalog does not list: what it is, read first.
            h += '<div class="sbody vscroll"><div class="table kv"><div class="trow"><span class="k">' + tt("Plugin") + '</span><span class="v">' + esc(ask.plugin.name + (ask.plugin.by ? ', ' + tr('by {0}', ask.plugin.by) : '')) + '</span></div>'
                + '<div class="trow"><span class="k">' + tt("Address") + '</span><span class="v mono">' + esc(ask.url) + '</span></div></div>'
                + '<div class="notice">' + tt('This plugin is not in the TV-Store catalog. Nobody at TV-Store has looked at it. Only turn it on when you trust who made it.') + '</div>'
                + (ask.hasScript ? plugCodeHtml() : '<div class="notice info">' + tt('It brings no code of its own: only its name, its texts and its colours.') + '</div>') + '</div>'
                + '<div class="sfoot"><div class="btns"><button class="btn grow f" data-k="plugaskno" data-act="plugaskno" data-default>' + tt("Leave it off") + '</button>'
                + '<button class="btn primary f" data-k="plugaskyes" data-act="plugaskyes"' + (plugBusy ? ' disabled' : '') + '>' + tt("Turn it on") + '</button></div><div class="hint">' + tt("RETURN leaves it off.") + '</div></div>';
            return h;
        }
        h += '<div class="sbody vscroll"><div class="notice info" style="margin-top:0">' + tt('A plugin adds a space of its own to TV-Store. Its maker looks after it, not TV-Store. Turn one from the catalog off and its card, its space and its apps are gone from the store.') + '</div><div class="opts crts">';
        if (!plugs.length) h += '<div class="opt crt"><div class="ot"><div class="ont">' + tt("No plugins yet") + '</div><div class="oh">' + tt("The catalog lists none, and none was added on this TV.") + '</div></div></div>';
        plugs.forEach(function (e) {
            var d = e.plugin, sel = plugSel === e.id;
            h += '<div class="opt crt f' + (sel ? ' sel' : '') + '" tabindex="0" data-k="plugrow:' + e.id + '" data-plugrow="' + e.id + '"><div class="ot">'
                + '<div class="ont">' + esc(d ? d.name : e.id) + badge(e.from === 'catalog' ? 'b-ok' : 'b-warn', tr(e.from === 'catalog' ? 'From the catalog' : 'Added by you')) + (e.hasScript ? badge('b-root', tr('Runs its own code')) : '') + (!d ? badge('b-warn', tr('Not loading')) : '') + '</div>'
                + '<div class="oh">' + esc(d ? (d.by ? tr('by {0}', d.by) + ' \u00b7 ' : '') + e.domain : e.url) + '</div>'
                + '<div class="oh' + (d ? '' : ' bad') + '">' + esc(d ? d.tagline || d.description || '' : tr('Not loading: {0}. The store is as if this plugin were not there.', e.error || tr('no answer from its address'))) + '</div></div>'
                + '<span class="sw' + (e.on ? ' on' : '') + '"><i></i></span></div>';
            if (!sel) return;
            h += '<div class="crtact"><div class="btns"><button class="btn grow f" data-k="plugtoggle" data-act="plugtoggle"' + (plugBusy || !d && !e.on ? ' disabled' : '') + '>' + (e.on ? tt('Turn off') : tt('Turn on')) + '</button>'
                + (e.from === 'user' ? '<button class="btn grow f" data-k="plugremove" data-act="plugremove"' + (plugBusy ? ' disabled' : '') + '>' + tt("Remove") + '</button>' : '') + '</div></div>';
        });
        h += '</div>' + iplugRowHtml();
        if (plugError) h += '<div class="notice bad">' + esc(plugError) + '</div>';
        // Add by address: a phone types it, the TV asks. Apps2Samsung on a phone or PC sends its own list.
        if (ownIpNow()) {
            var u = 'http://' + ownIpNow() + ':8077/plugins/new';
            h += '<div class="qrrow f stop" tabindex="0" data-k="stop:plugqr">' + qr(u, 120) + '<div><b>' + tt("Add a plugin by address") + '</b><span>' + th('Scan with your phone, or open {0} on a computer in the same network, and paste the address of the plugin file. TV-Store then asks here before it adds it. Apps2Samsung on a phone or PC can send its plugins too.', '<span class="mono">' + esc(u) + '</span>') + otherAddresses('/plugins/new') + '</span></div></div>';
        } else h += '<div class="notice info">' + tt('To add a plugin by address this TV needs to be on the network: the address is typed on a phone or PC, or sent from Apps2Samsung.') + '</div>';
        return h + '</div>';
    }
    function selectPlug(id) { plugSel = plugSel === id ? null : id; plugError = null; renderSheet(); focusKey('plugrow:' + id); }
    // After a change: the store without or with the plugin's apps, and the space left if it is gone.
    function plugsChanged(list) { usePlugs(list); storeHtml = null; }
    // A change to the plugins, with the page's token (only this screen may make one).
    function plugAction(route, b, back) {
        if (plugBusy) return;
        plugBusy = true; plugError = null; renderSheet();
        withUploadToken(function () {
            b.token = uploadToken;
            xhr('POST', route, b, function (err, res) {
                plugBusy = false;
                if (err || !res || !res.ok) plugError = tr('Could not change the plugins: {0}', err ? err.message : (res && res.error) || tr('no answer from the service'));
                else { plugsChanged(res.plugins); if (route === '/plugins/remove') plugSel = null; }
                plugAsk = null;
                if (sheet && sheet.mode === 'plugins') { renderSheet(); focusKey(back) || focusKey('plugrow:' + b.id) || focusFirst(); }
            }, null, 60000);
        });
    }
    function plugToggle() {
        if (plugSel === IPLUG_KEY) {
            if (!iplug()) return;
            // Turning it on asks first: it will install on this TV.
            if (!iplug().on) { plugAsk = IPLUG_KEY; renderSheet(true); return; }
            return iplugSwitch(false);
        }
        var e = plugs.filter(function (x) { return x.id === plugSel; })[0];
        if (!e) return;
        // Turning on one that the catalog does not list asks first.
        if (!e.on && e.from === 'user') { plugAsk = e.id; renderSheet(true); return; }
        plugAction('/plugins/enable', { id: e.id, enabled: !e.on }, 'plugtoggle');
    }
    // A plugin sent by address (the phone page, or A2SStore.addPlugins): what the service made of
    // its file is shown here, and it is added only on a yes.
    function offerPlugin(src, done) { plugOffers.push({ url: String((src && src.url) || ''), done: done || function () {} }); nextPlugOffer(); }
    function nextPlugOffer() {
        if (plugOffer || !plugOffers.length || loading || problem || offer) return;
        if (sheet && (sheet.mode === 'job' && job && job.running || sheet.mode === 'upload' || sheet.mode === 'remove' || sheet.mode === 'backup' || sheet.mode === 'restore' || sheet.mode === 'source')) return;   // the 3 s tick asks again
        plugOffer = plugOffers.shift();
        plugOffer.check = null; plugOffer.error = null; plugOffer.busy = false;
        openSheet({ mode: 'plugin' });
        xhr('POST', '/plugins/check', { url: plugOffer.url }, function (err, res) {
            if (!plugOffer || !sheet || sheet.mode !== 'plugin') return;
            if (err || !res || !res.ok) plugOffer.error = err ? err.message : (res && res.error) || tr('no answer from the service');
            else if (res.check.listed) plugOffer.error = tr('{0} is in the catalog already: its switch is under Settings, Plugins', res.check.plugin.name);
            else plugOffer.check = res.check;
            renderSheet(true);
        }, null, 90000);
    }
    function pluginOfferHtml() {
        var o = plugOffer || {}, c = o.check, d = c && c.plugin;
        var h = '<div class="shd"><div style="min-width:0"><div class="nm">' + esc(d ? d.name : tr('A plugin')) + '</div><div class="mt">' + esc(tr('Sent by its address') + (d && d.by ? ' \u00b7 ' + tr('by {0}', d.by) : '')) + '</div></div></div>';
        if (!c && !o.error) return h + '<div class="waiting" style="margin-top:22px"><span class="spin"></span>' + tt("Reading the plugin…") + '</div>'
            + '<div class="sfoot"><div class="btns"><button class="btn grow f" data-k="plugno" data-act="plugno" data-default>' + tt("Don’t add") + '</button></div></div>';
        if (o.error) return h + '<div class="notice bad">' + tt('This plugin cannot be added: {0}', o.error) + '</div><div class="table kv"><div class="trow"><span class="k">' + tt("Address") + '</span><span class="v mono">' + esc(o.url) + '</span></div></div>'
            + '<div class="sfoot"><div class="btns"><button class="btn grow f" data-k="plugno" data-act="plugno" data-default>' + tt("Close") + '</button></div></div>';
        h += '<div class="sbody vscroll">' + (d.description ? '<div class="sdesc">' + esc(d.description) + '</div>' : '')
            + '<div class="table kv"><div class="trow"><span class="k">' + tt("Address") + '</span><span class="v mono">' + esc(c.url) + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Shows") + '</span><span class="v">' + tt('the catalog\u2019s apps in the category \u2018{0}\u2019, in a space of its own', catName(d.category)) + '</span></div></div>'
            + '<div class="notice">' + tt('This plugin is not in the TV-Store catalog. Nobody at TV-Store has looked at it. Only add it when you trust who made it.') + '</div>'
            + (c.hasScript ? plugCodeHtml() : '<div class="notice info">' + tt('It brings no code of its own: only its name, its texts and its colours.') + '</div>')
            + (c.known ? '<div class="notice info">' + tt('This plugin is on the TV already. Adding it again takes its file from this address.') + '</div>' : '') + '</div>';
        return h + '<div class="sfoot"><div class="btns"><button class="btn f" data-k="plugno" data-act="plugno" data-default>' + tt("Don’t add") + '</button>'
            + '<button class="btn primary grow f" data-k="plugyes" data-act="plugyes"' + (o.busy ? ' disabled' : '') + '>' + (o.busy ? tt('Adding\u2026') : tt('Add and turn on')) + '</button></div><div class="hint">' + tt("RETURN does not add it.") + '</div></div>';
    }
    function answerPlugOffer(yes) {
        var o = plugOffer;
        if (!o || o.busy) return;
        function finish(r) {
            plugOffer = null; o.done(r);
            closeSheet(function () { renderPage(); focusFirst(); nextPlugOffer(); nextOffer(); });
        }
        if (!yes || !o.check) return finish({ url: o.url, added: false, error: o.error || 'declined on the TV' });
        o.busy = true; renderSheet();
        withUploadToken(function () {
            xhr('POST', '/plugins/add', { url: o.url, enable: true, token: uploadToken }, function (err, res) {
                if (err || !res || !res.ok) { o.busy = false; o.check = null; o.error = err ? err.message : (res && res.error) || tr('no answer from the service'); renderSheet(true); return; }
                plugsChanged(res.plugins);
                finish({ url: o.url, added: true, id: res.check.plugin.id, name: res.check.plugin.name });
            }, null, 90000);
        });
    }
    // The plugins from the service, at the start and with every look at the catalog.
    function loadPlugins(fresh, cb) {
        xhr('GET', '/plugins' + (fresh ? '?fresh=1' : ''), null, function (err, res) {
            if (!err && res && res.ok && Array.isArray(res.plugins)) usePlugs(res.plugins);
            if (cb) cb();
        }, null, 90000);
    }
    // Addresses typed on the phone page wait in the service; the tick's answer says how many.
    function takePlugOffers(n) {
        if (!n || plugOffer) return;
        withUploadToken(function () {
            xhr('POST', '/plugins/offers', { token: uploadToken }, function (err, res) {
                if (!err && res && res.ok && Array.isArray(res.offers)) res.offers.forEach(function (u) { offerPlugin({ url: u }); });
            }, null, 5000);
        });
    }

    // The pinned builds that are in the store now: [{ app, v }]. A pin whose app or build left the
    // catalog (or is hidden by Settings) stays stored and comes back with it.
    function pinned() {
        var out = [];
        pins.forEach(function (p) {
            var x = byKey(p.key); if (!x || apps.indexOf(x) < 0) return;
            for (var i = 0; i < x.variants.length; i++) if (x.variants[i].file === p.file) { out.push({ app: x, v: i }); return; }
        });
        return out;
    }
    var ready = null;          // the service's /ping
    var tvTizen = '';          // the Tizen version this TV runs ("4.0"), from the platform; '' off a TV
    var tvDuid = '';           // this TV's DUID (webapis.productinfo), held against each certificate's device list (#78); '' when it cannot be read
    var problem = null;        // { title, text } when the service or the catalog failed
    var loading = true;
    var view = 'install';      // 'install' | 'tv'
    var chip = 'all';          // 'all' or a category id
    var query = '';
    var hover = null;          // the app under the focus on the store page (the Selected card)
    var hoverHub = null;       // or the hub under it: 'vetro', or a plugin's id. The strip then says that hub.
    var tvSel = null;          // the app selected on the On the TV page
    var tvSelAuto = true;      // the page picked it, not the remote
    var sheet = null;          // { mode: 'app'|'job'|'settings', app, v, all }
    var job = null;            // the running or last install
    var queue = [];            // apps still to update after the current job ("Update all")
    var returnFocus = null;    // data-k to focus again when the sheet closes
    var storeHtml = null;      // what the store page was last built from, null when the page shows something else
    var selHtml = '';          // the Selected card as the page has it
    var rowsFit = 0;           // how many rows of cards the store shows at once; 0 when it is not laid out in rows
    var lineStops = [], linesRoom = 0, lineFirst = 0;   // one category or a search: its lines of cards (lineStopsOf()), the room the list has for them, and the first line it shows; no lines when not laid out so
    var linesHead = null;      // what the heading above those lines says for the first list: it names the list the first shown line is in
    var LINE_ROOM = 12;        // what shows under the last line: room for the card under the focus, which is a little larger
    var tvHtml = null;         // what the On the TV page was last built from, null when the page shows something else
    var confirmingAdult = false;
    var device = '';
    var tvIp = '';             // this TV's IP now, from systeminfo
    var tvIps = {}, tvNetType = '', addrSent = '';   // per adapter, the connection in use, and what the service was told
    var tvFree = 0;            // free bytes on the TV's own storage, 0 when unknown
    var tvStorage = [];        // every storage unit the TV names: [{ type, capacity, available }], for the service's log
    // Read again before an install and for the USB check: the free space is what an install runs out of.
    function readStorage(then) {
        try {
            tizen.systeminfo.getPropertyValue('STORAGE', function (st) {
                var units = (st && st.units) || [], list = [];
                for (var i = 0; i < units.length && i < 8; i++) list.push({ type: String(units[i].type || ''), capacity: typeof units[i].capacity === 'number' ? units[i].capacity : null, available: typeof units[i].availableCapacity === 'number' ? units[i].availableCapacity : null });
                tvStorage = list;
                if (units[0] && units[0].availableCapacity) tvFree = units[0].availableCapacity;
                if (then) then();
            }, function () { if (then) then(); });
        } catch (e) { if (then) then(); }
    }
    var usbDrives = [];        // mounted USB drives the service found (#195), [{ path, label }]
    var installTarget = 'internal';  // where the open app's install goes: 'internal' or a drive path
    var usbPickedFor = null;   // the app the install target was last reset for
    var usbWishFor = null;     // an upload whose sender asked for a USB drive, until a drive is picked for it
    var usbCheck = null, usbCheckBusy = false;   // what the check in Settings found, as a sentence
    var usbReading = false;    // the drives are being asked for: too early to say that there is none
    var upload = null;         // the file waiting in the service (#30), from /uploads
    var seenUpload = null;     // the id this page already asked about
    var uploadToken = null, uploadTokenError = null;
    var tried = [];            // what startService got from each address, for the error screen
    var officialCat = null;    // the official catalog as the service verified it
    // The catalog's format version when it is newer than this TV-Store knows (tizen-community-packages
    // docs/catalog.md, Versioning; the service's catalog.js has the same check): 0 when all is known.
    var KNOWN_SCHEMA = 1, catalogNewer = 0;
    function newerFormat(cat) {
        var top = 0;
        function see(v) { if (typeof v === 'number' && v % 1 === 0 && v > KNOWN_SCHEMA && v > top) top = v; }
        see(cat && cat.schemaVersion);
        ((cat && cat.providers) || []).forEach(function (p) { if (p && p.catalog) see(p.catalog.schemaVersion); });
        return top;
    }
    var sources = [];          // the independent repositories (#82), from /sources/catalog: [{ repositoryId, name, ..., manifest | error }]
    var srcFilter = 'all';     // 'all', 'official' or a repositoryId: the From chips
    var offers = [];           // sources Apps2Samsung sent (A2SStore.addSources) still to confirm: [{ src, done }]
    var offer = null;          // the one the sheet shows: { src, done, check, error, busy }
    var srcSel = null, srcConfirm = false, srcBusy = false, srcError = null;   // Settings, Sources

    // ---- settings, remembered on the TV -------------------------------------------------------------
    var SETTINGS_KEY = 'a2s.store.settings';
    var settings = (function () {
        // hideSelfNotice: the TV-Store version whose "vX is out" banner was dismissed (#43); the
        // banner comes back for the next release. autoUpdateApps, autoUpdateSelf: updates that
        // install by themselves (#154), both off by default. selfUpdate: the #41 switch, which
        // Settings no longer shows since autoUpdateSelf took its place. One that was on is kept
        // (Update under On the TV still works for TV-Store) until autoUpdateSelf is set either way.
        var s = { showAdult: false, showBeta: false, showNeedsHead: true, verboseLog: false, hideSelfNotice: '', selfUpdate: false, autoUpdateApps: false, autoUpdateSelf: false, autoUpdateClosed: false, autoUpdateChosen: false, autoUpdateOnly: [], usbInstall: false, cardDesc: false, language: '' };
        try {
            var saved = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || '{}');
            if (typeof saved.showAdult === 'boolean') s.showAdult = saved.showAdult;
            if (typeof saved.showNeedsHead === 'boolean') s.showNeedsHead = saved.showNeedsHead;
            // showBeta (#168): beta versions are offered, off by default.
            if (typeof saved.showBeta === 'boolean') s.showBeta = saved.showBeta;
            if (typeof saved.verboseLog === 'boolean') s.verboseLog = saved.verboseLog;
            if (typeof saved.hideSelfNotice === 'string') s.hideSelfNotice = saved.hideSelfNotice;
            if (typeof saved.selfUpdate === 'boolean') s.selfUpdate = saved.selfUpdate;
            if (typeof saved.autoUpdateApps === 'boolean') s.autoUpdateApps = saved.autoUpdateApps;
            if (typeof saved.autoUpdateSelf === 'boolean') s.autoUpdateSelf = saved.autoUpdateSelf;
            // autoUpdateClosed (#158): the service looks for updates when the TV starts it, without this screen.
            if (typeof saved.autoUpdateClosed === 'boolean') s.autoUpdateClosed = saved.autoUpdateClosed;
            // autoUpdateChosen, autoUpdateOnly: only the apps the user picked are updated by
            // themselves, by their key in the catalog. Off, every app is (All under Choose the apps).
            if (typeof saved.autoUpdateChosen === 'boolean') s.autoUpdateChosen = saved.autoUpdateChosen;
            if (Array.isArray(saved.autoUpdateOnly)) s.autoUpdateOnly = saved.autoUpdateOnly.filter(function (k) { return typeof k === 'string' && k; });
            // usbInstall (#195): installing to a USB drive, an experiment, off by default.
            if (typeof saved.usbInstall === 'boolean') s.usbInstall = saved.usbInstall;
            // cardDesc: the store of 0.3.82, where every card carries two lines of description.
            if (typeof saved.cardDesc === 'boolean') s.cardDesc = saved.cardDesc;
            // language: the one picked in Settings, 'en' too; nothing is the TV's own.
            if (typeof saved.language === 'string' && /^[a-z]{2,3}$/.test(saved.language)) s.language = saved.language;
        } catch (e) {}
        return s;
    })();
    function saveSettings() { try { window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) {} handPage(); }
    // The service keeps its own copy (it logs before the page is up); this page's setting wins.
    function syncVerbose() {
        if (ready && ready.verbose === settings.verboseLog) return;
        // Turned on: the claims are worked out again, so the log gets them (see claimOf).
        xhr('POST', '/settings', { verbose: settings.verboseLog }, function (err, res) { if (!err && res && res.ok && ready) ready.verbose = res.verbose; claimLog = ''; claims = null; });
    }

    // Installing to a USB drive (#195), EXPERIMENTAL: the switch lives in this page's settings, and the
    // service gets a copy so it honours an installPath only while the experiment is on. When on, the
    // mounted drives are read from the service for the "Where to install" picker.
    function syncUsb() {
        usbCheck = null;
        if (!ready || !ready.usb || ready.usb.enabled !== !!settings.usbInstall)
            xhr('POST', '/settings', { usb: { enabled: !!settings.usbInstall } }, function (err, res) { if (!err && res && res.ok && ready) ready.usb = res.usb; });
        if (settings.usbInstall) refreshStorages();
        else usbDrives = [];
    }
    function refreshStorages() {
        if (!settings.usbInstall) { usbDrives = []; return; }
        usbReading = true;
        xhr('GET', '/storages', null, function (err, res) {
            var now = !err && res && res.ok && res.usb ? res.usb : [], was = usbDrives;
            usbDrives = now; usbReading = false;
            // Drawn again only when the drives changed: a sheet that is being read stays as it is. A
            // file sent in for a drive waited for this answer before saying that there is none.
            var same = now.length === was.length && now.every(function (d, i) { return d.path === was[i].path; });
            if (sheet && ((!same && sheet.mode === 'app') || sheet.mode === 'upload')) renderSheet();
        });
    }
    function usbDriveByPath(p) { for (var i = 0; i < usbDrives.length; i++) if (usbDrives[i].path === p) return usbDrives[i]; return null; }
    // What the check found of the TV's own install log (a folder Log on the drive, which the TV fills
    // when the drive is plugged in or the TV starts with it in).
    function usbLogWords(t) {
        if (!t) return '';
        if (t.files) return ' ' + tr('The TV\u2019s own install log was on the drive and is now in the TV-Store log ({0} lines).', t.lines);
        if (!tpkDriveOk()) return '';
        if (t.made && t.made.length) return ' ' + tr('A folder named Log is now on the drive: pull the drive and plug it in again, or restart the TV, and the TV copies its own install log there. Then run this check once more.');
        if (t.have && t.have.length) return ' ' + tr('The folder Log on the drive is still empty: pull the drive and plug it in again, or restart the TV, then run this check once more.');
        return '';
    }
    // One row of the "Where to install" picker, in the same shape as the Variant and Version rows.
    function storeRow(val, label, sub, sel) {
        return '<div class="var f' + (sel ? ' sel' : '') + '" tabindex="0" data-k="store:' + esc(val) + '" data-store="' + esc(val) + '"><span class="radio"></span><span class="vl">' + esc(label) + '</span><span class="vv">' + esc(sub) + '</span></div>';
    }
    // Whether x's build v may go to a drive at all: the switch on, a drive plugged in, and never
    // TV-Store's own update. A .tpk is offered too, with a word that nobody has seen one land there.
    // A .tpk goes on a drive only on sets that have the part for it. Read from three firmwares, not
    // seen on a TV: a 2019 set (Tizen 5.0) and a 2020 set (Tizen 5.5) have it, a 2018 set (Tizen 4.0)
    // hands a .tpk to an installer that knows no USB drive. A set whose version is not known is not
    // held back.
    function tpkDriveOk() { var n = parseFloat(tvTizen); return !(n > 0 && n < 5); }
    function isTpk(v) { return /\.tpk$/i.test(String((v && v.file) || '')); }
    function usbOffered(x, v) { return !!(settings.usbInstall && (!iplugSigns() || (ready && ready.certReady)) && usbDrives.length && (!isTpk(v) || tpkDriveOk()) && !isSelf(x) && !(v.packageId && v.packageId === (selfInfo() || {}).packageId) && /\.(wgt|tpk)$/i.test(String(v.file || ''))); }
    // The picker for the sheet of x (an app's page, or a file sent in), '' when there is nothing to
    // pick. The target starts at the TV's storage for every app, goes back there when the picked drive
    // is gone, and starts at the drive for a file whose sender asked for one (wish).
    function storePicker(x, v, can, wish) {
        if (usbPickedFor !== x.key) { installTarget = 'internal'; usbPickedFor = x.key; usbWishFor = wish ? x.key : null; }
        if (installTarget !== 'internal' && !usbDriveByPath(installTarget)) installTarget = 'internal';
        if (can && settings.usbInstall && usbDrives.length && isTpk(v) && !tpkDriveOk() && !usbOffered(x, v))
            return '<div class="notice info">' + tt('Installs on the TV\u2019s storage: a TV with Tizen {0} cannot put a .tpk on a USB drive.', tvTizen) + '</div>';
        if (!can || !usbOffered(x, v)) return '';
        if (usbWishFor === x.key) { installTarget = usbDrives[0].path; usbWishFor = null; }
        var h = '<div class="vhead"><span class="t">' + tt("Where to install") + '</span><span class="h">' + tt("OK picks a place") + '</span></div><div class="vbox">'
            + storeRow('internal', tr('TV storage'), tr('The TV\u2019s own internal storage'), installTarget === 'internal')
            + usbDrives.map(function (d) { return storeRow(d.path, tr('USB drive'), d.label, installTarget === d.path); }).join('')
            + '</div>';
        if (installTarget !== 'internal') h += '<div class="notice info">' + esc(tr('Apps on a USB drive stop working while it is unplugged, and come back when you plug it in again. This is new and only tried on some models.')
            + ' ' + tr('Everything goes on the drive: the download, the signed copy and the app itself. Nothing is put on the TV\u2019s storage, so it also works when that is full. If the TV does not take the app on the drive, it is not installed.')
            + (/\.tpk$/i.test(String(v.file || '')) ? ' ' + tr('This app is a .tpk, which the TV installs on a drive in a slower way than other apps: a large one can take several minutes.') : '')) + '</div>';
        return h;
    }
    // The drive x's install goes to, as picked on its sheet; null for the TV's own storage.
    function usbTarget(x, v) { return usbPickedFor === x.key && installTarget !== 'internal' && usbOffered(x, v) && usbDriveByPath(installTarget) ? installTarget : null; }
    // The check in Settings: does the TV's own installer answer TV-Store on this model, and which
    // drives are there. Nothing is installed; what it found is in the log for a report.
    function usbCheckRow() {
        if (!settings.usbInstall) return '';
        var hint = usbCheckBusy ? tr('Asking the TV\u2026') : usbCheck || tr('Asks the TV\u2019s own installer for its list of apps, to see whether it answers TV-Store on this model, and looks for plugged-in drives. Nothing is installed. What it finds goes into the TV-Store log.');
        return '<div class="opt f" tabindex="0" data-k="usbcheck" data-act="usbcheck"><div class="ot"><div class="ont">' + tt("Check USB installing on this TV") + '</div><div class="oh">' + esc(hint) + '</div></div>' + CHEV + '</div>';
    }
    function runUsbCheck() {
        if (usbCheckBusy) return;
        usbCheckBusy = true; renderSheet(); focusKey('usbcheck');
        readStorage();
        xhr('POST', '/usb/probe', { storage: tvStorage }, function (err, res) {
            usbCheckBusy = false;
            var drives = !err && res && res.drives ? res.drives : [], names = drives.map(function (d) { return d.label; }).join(', ');
            if (!err && res && res.drives) usbDrives = drives;
            usbCheck = err ? tr('The check did not run: {0}.', err.message)
                : (res.ok ? tr('The TV\u2019s installer answered TV-Store.') : tr('The TV\u2019s installer did not answer TV-Store{0}, so on this model an app cannot be put on a USB drive.', res.error ? ' (' + res.error + ')' : res.status ? ' (' + tr('status {0}', res.status) + ')' : ''))
                    + ' ' + (drives.length ? tr('Drives found: {0}.', names) : tr('No drive found; plug one in and check again.'))
                    + (res.ok && drives.length ? ' ' + tr('Pick the drive on an app\u2019s page to try an install.') : '')
                    + usbLogWords(res.tvLog) + ' ' + tr('The TV-Store log has the details for a report.');
            if (sheet && sheet.mode === 'settings') { renderSheet(); focusKey('usbcheck'); }
        }, null, 45000);
    }

    // The sdb relay (#52): lives in the service, not in this page's settings, since it is a port the
    // service holds open; /ping carries its state and POST /settings { relay } changes it. With
    // Developer Mode's Host PC IP at 127.0.0.1 the TV's sdbd takes only loopback, which locks every
    // phone and PC out; the relay hands their connections to sdbd over loopback, so Apps2Samsung
    // (3.2 or newer) reaches this TV from any address without anyone typing one into Developer Mode.
    var relayBusy = false, relayError = null;   // relayError: why the last switch flip failed, shown under the row
    function relayAddress() { var r = ready && ready.relay; return (ready && ready.ownIp ? ready.ownIp : tr('this TV')) + ':' + (r && (r.port || r.configuredPort) || 26201); }
    function relayRow() {
        var r = ready && ready.relay;
        if (!r) return '';
        // r.auto: on by itself, since this TV's Host PC IP is 127.0.0.1 and the switch was never used (0.3.28).
        var hint = r.enabled
            ? (r.listening ? tr(r.auto ? 'On by default, because Host PC IP is 127.0.0.1: Apps2Samsung connects through {0}.' : 'On: Apps2Samsung connects through {0}.', relayAddress()) : tr('On, but not running.')) + ' ' + tr(r.allow && r.allow.length ? 'Only the devices picked below can install apps through this port.' : 'Any device in your network can install apps through this port while it is on.')
            : tr('Lets Apps2Samsung on a phone or PC reach this TV while Developer Mode\'s Host PC IP is 127.0.0.1, so you never type an address into Developer Mode again.')
                + (r.chosen === false ? ' ' + tr('Turns on by itself when Host PC IP is 127.0.0.1.') : '');
        return '<div class="opt f" tabindex="0" data-k="opt:relay" data-opt="relay"><div class="ot"><div class="ont">' + tt("Connect from Apps2Samsung (sdb relay)") + '</div><div class="oh">' + esc(hint) + '</div></div>'
            + '<span class="sw' + (r.enabled ? ' on' : '') + '"><i></i></span></div>';
    }
    // Who may connect (the relay's allow list, which holds for the store in a browser too): the phones
    // and PCs that came by since TV-Store started, each with a switch, so nobody types an address with
    // the remote. None on: any device in the network. One or more on: only those.
    function devicesRows() {
        var r = ready && ready.relay;
        if (!r || !(r.enabled || browserOn())) return '';
        var allow = r.allow || [], seen = r.seen || [], rows = [];
        seen.forEach(function (d) { rows.push(d); });
        allow.forEach(function (ip) { if (!seen.some(function (d) { return d.ip === ip; })) rows.push({ ip: ip }); });
        var h = '<div class="opt"><div class="ot"><div class="ont">' + tt("Devices that may connect") + '</div><div class="oh">'
            + esc(allow.length ? tr(allow.length === 1 ? 'Only the device switched on here, from Apps2Samsung or a browser. Switch all off to let any device in your network in again.' : 'Only the {0} devices switched on here, from Apps2Samsung or a browser. Switch all off to let any device in your network in again.', allow.length)
                : rows.length ? tr('Any device in your network, from Apps2Samsung or a browser. Switch one on and only the devices you picked can connect.')
                : tr('Any device in your network, from Apps2Samsung or a browser. Once a phone or PC has connected it is listed here, and you can pick the ones that may.')) + '</div></div></div>';
        rows.forEach(function (d) {
            var on = allow.indexOf(d.ip) >= 0, when = '';   // the time of day, '' when it cannot be read
            try { if (d.at) { var t = new Date(d.at); when = t.getHours() + ':' + (t.getMinutes() < 10 ? '0' : '') + t.getMinutes(); } } catch (e) {}
            var how = d.via === 'browser' ? tr('a browser') : 'Apps2Samsung';
            var out = d.refused && allow.length > 0;   // kept out, and still would be
            var hint = !d.at ? tr('Not seen since TV-Store started.')
                : d.refused && !out ? tr(when ? 'Last tried at {0} from {1}.' : 'Last tried from {1}.', when, how)
                : out ? tr(when ? 'Kept out at {0} ({1}): not one of the devices you picked.' : 'Kept out ({1}): not one of the devices you picked.', when, how)
                : tr(when ? 'Connected at {0} from {1}.' : 'Connected from {1}.', when, how);
            h += '<div class="opt f" tabindex="0" data-k="opt:allow:' + esc(d.ip) + '" data-opt="allow:' + esc(d.ip) + '"><div class="ot"><div class="ont mono">' + esc(d.ip) + '</div><div class="oh' + (out && !on ? ' warn' : '') + '">' + esc(hint) + '</div></div>'
                + '<span class="sw' + (on ? ' on' : '') + '"><i></i></span></div>';
        });
        return h;
    }
    function toggleAllow(ip) {
        if (!ready || !ready.relay || relayBusy) return;
        var allow = (ready.relay.allow || []).slice(), i = allow.indexOf(ip);
        if (i >= 0) allow.splice(i, 1); else allow.push(ip);
        relayBusy = true;
        xhr('POST', '/settings', { relay: { allow: allow } }, function (err, res) {
            relayBusy = false;
            if (!err && res && res.ok) { ready.relay = res.relay; relayError = null; }
            else relayError = { want: 'change who may connect to', why: err ? err.message : (res && res.error) || tr('no answer from the service') };
            renderSheet(); focusKey('opt:allow:' + ip);
        });
    }
    function relayNotice() {
        var r = ready && ready.relay;
        if (!r) return '';
        // A flip that the service refused or that got no answer: said here, since this sheet has no
        // hint line for flash() and a re-render would wipe one anyway.
        var flip = relayError ? '<div class="notice bad">' + tt(relayError.want === 'turn on' ? 'Could not turn on the relay: {0}' : relayError.want === 'turn off' ? 'Could not turn off the relay: {0}' : 'Could not change who may connect to the relay: {0}', relayError.why) + '</div>' : '';
        if (!r.enabled) return flip;
        // Another app has the port (#90): Vetro's sdb tunnel sits on 26201 too, and turning it off and on
        // will not free it. Installs from this TV go through that app's tunnel instead.
        if (r.error && /EADDRINUSE/.test(r.error)) return flip + '<div class="notice bad">' + tt('Another app on this TV already uses port {0} (Vetro\u2019s sdb tunnel does), so the relay cannot start. TV-Store still installs through that app\u2019s tunnel, once Vetro\u2019s \u201cAllow SDB from the local network\u201d is on (the TV keeps apps out of each other\u2019s ports otherwise). That app runs in the background even when it is closed, so the port stays taken; the same switch lets Apps2Samsung on a phone or PC in.', r.configuredPort || 26201) + '</div>';
        if (r.error) return flip + '<div class="notice bad">' + tt('The relay could not start: {0}. Turn it off and on again; if that does not help, restart TV-Store.', r.error) + '</div>';
        if (!r.listening) return flip + '<div class="notice">' + tt('The relay is starting…') + '</div>';
        return flip + '<div class="notice info">' + tt('Once: on the TV open Apps, type 1 2 3 4 5, set Host PC IP to 127.0.0.1 and restart the TV. From then on Apps2Samsung 3.2 or newer finds {0} by itself. This TV keeps installing from TV-Store either way.', relayAddress()) + '</div>'
            + relayFailureNotice(r);
    }
    // The last connection through the relay that failed, with why (#58): the sdb protocol cannot tell
    // the phone or PC, so it sees "connection reset" and this screen says what happened.
    function relayFailureNotice(r) {
        var f = r.lastFailure;
        if (!f) return '';
        var when = '';   // the time of day, '' when it cannot be read
        try { var d = new Date(f.at); when = d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes(); } catch (e) {}
        return '<div class="notice bad">' + esc(tr(f.client ? (when ? 'The last connection from {0} at {1} failed: {2}.' : 'The last connection from {0} failed: {2}.') : (when ? 'The last connection at {1} failed: {2}.' : 'The last connection failed: {2}.'), f.client, when, f.reason)
            + (r.served ? ' ' + tr(r.served === 1 ? '{0} connection went through since TV-Store started.' : '{0} connections went through since TV-Store started.', r.served) : '')) + '</div>';
    }
    // While Settings is open with the relay on, keep its state fresh: a failed connection shows up here
    // within a few seconds, which is when the person at the TV is looking for it.
    function refreshRelay() {
        if (!sheet || sheet.mode !== 'settings' || !ready || !ready.relay || !(ready.relay.enabled || browserOn()) || relayBusy) return;
        xhr('GET', '/ping', null, function (err, res) {
            if (err || !res || !res.relay || !sheet || sheet.mode !== 'settings' || relayBusy) return;
            var before = JSON.stringify(ready.relay);
            ready.relay = res.relay;
            if (JSON.stringify(res.relay) !== before) renderSheet();
        }, null, 2500);
    }
    function toggleRelay() {
        if (!ready || !ready.relay || relayBusy) return;
        var want = !ready.relay.enabled;
        relayBusy = true;
        xhr('POST', '/settings', { relay: { enabled: want } }, function (err, res) {
            relayBusy = false;
            if (!err && res && res.ok) { ready.relay = res.relay; relayError = null; }
            else relayError = { want: want ? 'turn on' : 'turn off', why: err ? err.message : (res && res.error) || tr('no answer from the service') };
            renderSheet(); focusKey('opt:relay');
        });
    }

    // The installer switch (#57, #67, #68; off by default since 0.3.20): whether a signed package may go to the TV's own installer
    // (wascmd, run by the service) or only through sdbd, as before 0.3.16. Lives in the service like
    // the relay: /ping carries it (installer.mode, and installer.off when the service learned on its
    // own to keep to sdbd), POST /settings { installer: { mode } } flips it.
    var installerBusy = false, installerError = null;
    function installerRow() {
        if (iplugOn()) {
            var ip = iplug();
            return '<div class="opt"><div class="ot"><div class="ont">' + tt('Installer: {0}', ip.name) + '</div><div class="oh">'
                + esc(tr(ip.signs ? (ip.prompts ? 'Installs go to {0}, a program on this TV that signs them itself and asks here before each one. Its switch is under Plugins.' : 'Installs go to {0}, a program on this TV that signs them itself. Its switch is under Plugins.')
                    : (ip.prompts ? 'Installs go to {0}, a program on this TV and asks here before each one. Its switch is under Plugins.' : 'Installs go to {0}, a program on this TV. Its switch is under Plugins.'), ip.name)) + '</div></div>' + badge('b-ok', tr('On')) + '</div>';
        }
        var i = ready && ready.installer;
        if (!i) return '';
        var on = i.mode === 'auto', w = i.wascmd || {};
        var hint = !on ? tr('Off: installs go through the TV\'s developer connection (sdbd). On, TV-Store hands an install to the TV\'s own installer first; on every TV tried so far (Tizen 5 and 9) that took the service down, so leave this off unless you want to report what your TV does.')
            : i.off ? tr('On, but TV-Store keeps to sdbd on this TV anyway: {0}. Turn this off and on again to let it try the TV\'s own installer once more.', i.off.why)
            : w.available ? tr('On: TV-Store hands an install to the TV\'s own installer first and uses sdbd when that does not work. If the service stops during an install, turn this off.')
            : tr(w.denied ? 'On, but this TV lets TV-Store install through sdbd only anyway (it may not run {0}: {1}).' : 'On, but this TV lets TV-Store install through sdbd only anyway.', w.path, w.denied);
        return '<div class="opt f" tabindex="0" data-k="opt:installer" data-opt="installer"><div class="ot"><div class="ont">' + tt('Try the TV\'s own installer (wascmd)') + '</div><div class="oh">' + esc(hint) + '</div></div>'
            + '<span class="sw' + (on ? ' on' : '') + '"><i></i></span></div>';
    }
    function installerNotice() { return installerError ? '<div class="notice bad">' + tt('Could not change the installer setting: {0}', installerError) + '</div>' : ''; }
    function toggleInstaller() {
        if (!ready || !ready.installer || installerBusy) return;
        var want = ready.installer.mode === 'sdb' ? 'auto' : 'sdb';
        installerBusy = true;
        xhr('POST', '/settings', { installer: { mode: want } }, function (err, res) {
            installerBusy = false;
            if (!err && res && res.ok && res.installer) { ready.installer = res.installer; installerError = null; }
            else installerError = err ? err.message : (res && res.error) || tr('no answer from the service');
            renderSheet(); focusKey('opt:installer');
        });
    }

    // The signing certificates on this TV (#78): one row per profile the service holds, with what a
    // user needs to tell them apart and to see why one cannot install here. OK on a row offers "Use
    // as default" (the profile tried first when an app has none of its own; a pick made here survives
    // the next arm from a phone or PC) and "Remove", which asks first. Fingerprint: the first 12
    // characters of the id, the same value the Apps2Samsung debug log prints.
    var certSel = null, certConfirm = false, certBusy = false, certError = null;
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var EXPIRES_SOON_DAYS = 30;
    function dayOf(iso) { var d = new Date(iso); return isNaN(d.getTime()) ? '' : d.getUTCDate() + ' ' + tr(MONTHS[d.getUTCMonth()]) + ' ' + d.getUTCFullYear(); }
    function daysLeft(iso) { var t = new Date(iso).getTime(); return isNaN(t) ? null : Math.ceil((t - Date.now()) / 864e5); }
    function certName(c) { return c.name || c.id.slice(0, 12); }
    // How long a profile holds: the author certificate, and the distributor one when it runs out first.
    function certExpiry(c) {
        var dist = false, iso = c.validUntil;
        if (c.distributorValidUntil && (!iso || new Date(c.distributorValidUntil) < new Date(iso))) { dist = true; iso = c.distributorValidUntil; }
        var left = iso ? daysLeft(iso) : null;
        if (left === null) return { cls: '', text: tr('Expiry not known') };
        if (left <= 0) return { cls: ' bad', text: tr(dist ? 'Distributor certificate expired on {0}; the TV may refuse apps signed with it' : 'Expired on {0}; the TV may refuse apps signed with it', dayOf(iso)) };
        if (left <= EXPIRES_SOON_DAYS) return { cls: ' warn', text: tr(dist
            ? (left === 1 ? 'Distributor certificate valid until {0}, tomorrow. Create a new one in Apps2Samsung and arm TV-Store again' : 'Distributor certificate valid until {0}, in {1} days. Create a new one in Apps2Samsung and arm TV-Store again')
            : (left === 1 ? 'Valid until {0}, tomorrow. Create a new one in Apps2Samsung and arm TV-Store again' : 'Valid until {0}, in {1} days. Create a new one in Apps2Samsung and arm TV-Store again'), dayOf(iso), left) };
        return { cls: '', text: tr(dist ? 'Distributor certificate valid until {0}' : 'Valid until {0}', dayOf(iso)) };
    }
    // Whether the distributor certificate lists this TV. A certificate without a device list (a Tizen
    // Studio one) says nothing either way.
    function certCoverage(c) {
        var list = c.deviceIds || [];
        if (!list.length) return { cls: '', text: tr('No device list in the certificate') };
        function has(id) { id = String(id || '').toUpperCase(); return !!id && list.some(function (d) { return String(d).toUpperCase() === id; }); }
        // The id sdbd gives is the one Samsung puts in a certificate (the service reads it once a
        // developer connection was open): held against the list, it says yes or no.
        var real = ready && ready.duid;
        if (real) return has(real) ? { cls: '', text: tr('Covers this TV') } : { cls: ' bad', text: tr('Does not cover this TV ({0}), so it cannot install here', real) };
        if (has(tvDuid)) return { cls: '', text: tr('Covers this TV') };
        // No match says nothing: on many sets the id an app can read is not the one Samsung puts in
        // a certificate (this said "does not cover" on a TV the certificate installed on fine).
        return { cls: '', text: list.length === 1 ? tr('Made for the TV with id {0}', list[0]) : tr('Made for {0} TVs: {1}', list.length, list.slice(0, 3).join(', ') + (list.length > 3 ? ', \u2026' : '')) };
    }
    function certsBlock() {
        var list = (ready && ready.certificates) || [];
        if (!armed() || !list.length || !list[0].id) return '';   // an older service sends no ids: the line in the table below says it
        var h = '<div class="vhead"><span class="t">' + tt("Signing certificates") + '</span><span class="h">' + tt('{0} on this TV', list.length) + '</span></div><div class="opts crts">';
        list.forEach(function (c) {
            var sel = c.id === certSel, exp = certExpiry(c), cov = certCoverage(c);
            var lvl = tr(c.level === 'partner' ? 'Partner' : c.level === 'public' ? 'Public' : 'Unknown level, used as Public');
            h += '<div class="opt crt f' + (sel ? ' sel' : '') + '" tabindex="0" data-k="certrow:' + c.id + '" data-certrow="' + c.id + '"><div class="ot">'
                + '<div class="ont">' + esc(certName(c)) + (c.primary ? badge('b-ok', tr('Default')) : '') + '</div>'
                + '<div class="oh">' + th(c.primary && c.chosenOnTv ? '{0} · author {1} · chosen on this TV' : '{0} · author {1}', esc(lvl), '<span class="fp">' + esc(c.id.slice(0, 12)) + '</span>') + '</div>'
                + '<div class="oh' + exp.cls + '">' + esc(exp.text) + '</div>'
                + '<div class="oh' + cov.cls + '">' + esc(cov.text) + '</div></div></div>';
            if (!sel) return;
            if (certConfirm) {
                var last = list.length === 1;
                h += '<div class="crtact"><div class="notice">' + tt(last
                        ? 'Remove \u2018{0}\u2019 from this TV? It is the only one here: TV-Store cannot install anything until a phone or PC arms it again.'
                        : 'Remove \u2018{0}\u2019 from this TV? Apps installed with it cannot be updated from TV-Store until a phone or PC arms this TV with it again.', certName(c)) + '</div>'
                    + '<div class="btns"><button class="btn danger grow f" data-k="certremoveyes" data-act="certremoveyes"' + (certBusy ? ' disabled' : '') + '>' + tt("Remove") + '</button><button class="btn f" data-k="certremoveno" data-act="certremoveno">' + tt("Cancel") + '</button></div></div>';
            } else {
                h += '<div class="crtact"><div class="btns">' + (c.primary ? '' : '<button class="btn primary grow f" data-k="certdefault" data-act="certdefault"' + (certBusy ? ' disabled' : '') + '>' + tt("Use as default") + '</button>')
                    + '<button class="btn grow f" data-k="certremove" data-act="certremove"' + (certBusy ? ' disabled' : '') + '>' + tt("Remove") + '</button></div></div>';
            }
        });
        h += '</div>';
        if (certError) h += '<div class="notice bad">' + esc(certError) + '</div>';
        if (list.length > 1) h += '<div class="notice info">' + tt('An app is signed with the certificate it was installed with first, then with the default, then with the rest. An app that needs a Partner certificate only takes a Partner one.') + '</div>';
        return h;
    }
    function selectCert(id) { certSel = certSel === id ? null : id; certConfirm = false; certError = null; renderSheet(); focusKey('certrow:' + id); }
    function certAction(route, then) {
        if (!certSel || certBusy) return;
        var id = certSel;
        certBusy = true; certError = null;
        xhr('POST', route, { id: id }, function (err, res) {
            certBusy = false;
            if (err || !res || !res.ok) { certError = tr('Could not change the certificates: {0}', (err ? err.message : (res && res.error) || tr('no answer from the service'))); renderSheet(); focusKey('certrow:' + id); return; }
            var next = {};
            for (var k in ready) if (ready.hasOwnProperty(k)) next[k] = ready[k];
            next.certificates = res.certificates || []; next.certCount = res.certCount || 0; next.certReady = !!res.certReady;
            next.certNames = next.certificates.map(function (c) { return c.name; });
            certConfirm = false;
            setReady(next);
            then(id);
        });
    }

    // Settings, Sources (#82): the official catalog, always there, then every repository Apps2Samsung
    // sent, with when it last verified or why it does not. OK on a repository offers Turn off / on
    // and Remove (which asks first). Adding one only happens through Send sources to TV.
    function whenOf(iso) {
        var d = new Date(iso); if (!iso || isNaN(d.getTime())) return '';
        return d.getDate() + ' ' + tr(MONTHS[d.getMonth()]) + ' ' + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
    }
    function fpShort(fp) { return String(fp || '').slice(0, 16).replace(/(.{4})(?=.)/g, '$1 '); }
    function sourcesBlock() {
        var list = (ready && ready.sources) || [];
        var official = catalogApps.filter(function (x) { return x.source === 'official'; }).length;
        var h = '<div class="vhead"><span class="t">' + tt("Sources") + '</span><span class="h">' + (list.length ? tt('{0} on this TV', list.length + 1) : tt('Only the official catalog')) + '</span></div><div class="opts crts">'
            + '<div class="opt crt"><div class="ot"><div class="ont">' + tt('Official') + badge('b-mute', tr('Always on')) + '</div><div class="oh">' + tt('The Apps2Samsung catalog, {0} apps, signature checked. It cannot be removed.', official) + '</div></div></div>';
        list.forEach(function (s) {
            var sel = s.repositoryId === srcSel, full = null;
            sources.forEach(function (t) { if (t.repositoryId === s.repositoryId) full = t; });
            var err = full && full.error ? full.error : s.enabled !== false && !s.ok && s.lastError ? s.lastError : '';
            // What it last said, as one line: each part that is known, in the order checked, apps, signed.
            var state = s.enabled === false ? { cls: '', text: tr('Turned off: its apps are not shown, and nothing installs from it') }
                : err ? { cls: ' bad', text: s.lastOkAt ? tr('Not loading: {0} (last good {1})', err, whenOf(s.lastOkAt)) : tr('Not loading: {0}', err) }
                : { cls: '', text: tr('Checked {0}', whenOf(s.lastOkAt)) + (s.apps != null ? ', ' + tr(s.apps === 1 ? '{0} app' : '{0} apps', s.apps) : '') + (s.lastGeneratedAt ? ', ' + tr('signed {0}', whenOf(s.lastGeneratedAt)) : '') };
            h += '<div class="opt crt f' + (sel ? ' sel' : '') + '" tabindex="0" data-k="srcrow:' + esc(s.repositoryId) + '" data-srcrow="' + esc(s.repositoryId) + '"><div class="ot">'
                + '<div class="ont">' + esc(s.name || s.repositoryId) + (s.enabled === false ? badge('b-mute', tr('Off')) : err ? badge('b-warn', tr('Not loading')) : '') + '</div>'
                + '<div class="oh">' + th(s.maintainer ? 'by {0} · {1} · key {2}' : '{1} · key {2}', esc(s.maintainer), esc(s.domain), '<span class="fp">' + esc(fpShort(s.fingerprint)) + '</span>') + '</div>'
                + '<div class="oh' + state.cls + '">' + esc(state.text) + '</div></div></div>';
            if (!sel) return;
            if (srcConfirm) {
                h += '<div class="crtact"><div class="notice">' + tt('Remove ‘{0}’ from this TV? Apps installed from it stay on the TV, but get no updates until Apps2Samsung sends this source again.', s.name || s.repositoryId) + '</div>'
                    + '<div class="btns"><button class="btn danger grow f" data-k="srcremoveyes" data-act="srcremoveyes"' + (srcBusy ? ' disabled' : '') + '>' + tt("Remove") + '</button><button class="btn f" data-k="srcremoveno" data-act="srcremoveno">' + tt("Cancel") + '</button></div></div>';
            } else {
                h += '<div class="crtact"><div class="btns"><button class="btn grow f" data-k="srctoggle" data-act="srctoggle"' + (srcBusy ? ' disabled' : '') + '>' + tt(s.enabled === false ? 'Turn on' : 'Turn off') + '</button>'
                    + '<button class="btn grow f" data-k="srcremove" data-act="srcremove"' + (srcBusy ? ' disabled' : '') + '>' + tt("Remove") + '</button></div></div>';
            }
        });
        h += '</div>';
        if (srcError) h += '<div class="notice bad">' + esc(srcError) + '</div>';
        h += '<div class="notice info">' + tt('More sources come from Apps2Samsung on a phone or PC: add a signed repository there, then pick this TV there, open TV-Store and press Send sources to TV. TV-Store asks here before it adds one. Every app shows which source it comes from, and updates only from that source.') + '</div>';
        return h;
    }
    function selectSource(id) { srcSel = srcSel === id ? null : id; srcConfirm = false; srcError = null; renderSheet(); focusKey('srcrow:' + id); }
    // A change to the sources, with the page's token (only this screen may make one).
    function sourceAction(route, extra, then) {
        if (!srcSel || srcBusy) return;
        var id = srcSel;
        srcBusy = true; srcError = null; renderSheet();
        withUploadToken(function () {
            var b = { repositoryId: id, token: uploadToken };
            for (var k in extra) if (extra.hasOwnProperty(k)) b[k] = extra[k];
            xhr('POST', route, b, function (err, res) {
                if (err || !res || !res.ok) { srcBusy = false; srcError = tr('Could not change the sources: {0}', (err ? err.message : (res && res.error) || tr('no answer from the service'))); renderSheet(); focusKey('srcrow:' + id); return; }
                if (ready) ready.sources = res.sources || [];
                loadSources(false, function () {
                    srcBusy = false; srcConfirm = false;
                    rebuild(); renderPage(); then(id);
                });
            });
        });
    }

    // Send sources to TV (#82): Apps2Samsung calls A2SStore.addSources, and each source waits here
    // until the person at the TV has seen what the service verified (name, maintainer, domain, the
    // key's fingerprint, how many apps) and said yes or no.
    function offerSource(src, done) { offers.push({ src: src, done: done }); nextOffer(); }
    function nextOffer() {
        if (offer || !offers.length || loading || problem) return;
        if (sheet && (sheet.mode === 'job' && job && job.running || sheet.mode === 'upload' || sheet.mode === 'remove' || sheet.mode === 'backup' || sheet.mode === 'restore')) return;   // the 3 s tick asks again
        offer = offers.shift();
        offer.check = null; offer.error = null; offer.busy = false;
        openSheet({ mode: 'source' });
        xhr('POST', '/sources/check', offer.src, function (err, res) {
            if (!offer || !sheet || sheet.mode !== 'source') return;
            if (err || !res || !res.ok) offer.error = err ? err.message : (res && res.error) || tr('no answer from the service');
            else offer.check = res.source;
            renderSheet(true);
        }, null, 120000);
    }
    function sourceHtml() {
        var o = offer, src = (o && o.src) || {}, c = o && o.check;
        var h = '<div class="shd"><div style="min-width:0"><div class="nm">' + esc(c ? c.name : src.moved ? (src.name ? tr('Where {0} moved', src.name) : tr('Where the app moved')) : src.name || tr('A new source')) + '</div><div class="mt">' + esc(tr(src.moved ? 'Named by the official catalog' : 'Sent from Apps2Samsung') + (c ? ' · ' + c.domain : '')) + '</div></div></div>';
        if (!c && !o.error) return h + '<div class="waiting" style="margin-top:22px"><span class="spin"></span>' + tt("Checking the source and its signature…") + '</div>'
            + '<div class="sfoot"><div class="btns"><button class="btn grow f" data-k="srcno" data-act="srcno" data-default>' + tt("Don’t add") + '</button></div></div>';
        if (o.error) return h + '<div class="notice bad">' + tt('This source cannot be added: {0}', o.error) + '</div>'
            + '<div class="sfoot"><div class="btns"><button class="btn grow f" data-k="srcno" data-act="srcno" data-default>' + tt("Close") + '</button></div></div>';
        if (c.description) h += '<div class="sdesc">' + esc(c.description) + '</div>';
        h += '<div class="table kv"><div class="trow"><span class="k">' + tt("Maintainer") + '</span><span class="v">' + esc(c.maintainer) + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Address") + '</span><span class="v">' + esc(c.domain) + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Apps") + '</span><span class="v">' + tt(c.apps === 1 ? '{0} app, signed {1}' : '{0} apps, signed {1}', c.apps, whenOf(c.generatedAt)) + '</span></div>'
            + '<div class="trow fprow"><span class="k">' + tt("Key fingerprint (SHA-256)") + '</span><span class="fpbig">' + esc(c.fingerprint.slice(0, 32).replace(/(.{4})(?=.)/g, '$1 ')) + '<br>' + esc(c.fingerprint.slice(32).replace(/(.{4})(?=.)/g, '$1 ')) + '</span></div></div>';
        if (c.keyChanged) h += '<div class="notice bad">' + tt('This source is on the TV already, with another key. The publisher changed keys: add it only if Apps2Samsung showed you the same new key.') + '</div>';
        else if (c.known && !c.movedFrom) h += '<div class="notice info">' + tt('This source is on the TV already. Adding it again turns it on and keeps its apps where they are.') + '</div>';
        if (c.movedFrom) h += '<div class="notice info">' + tt(c.movedFrom.length === 1 ? 'The official catalog says an app on its list moved here, and names this key, so the key is vouched for by the signed catalog. Apps you have from there take their updates from this repository once it is added.' : 'The official catalog says {0} apps on its list moved here, and names this key, so the key is vouched for by the signed catalog. Apps you have from there take their updates from this repository once it is added.', c.movedFrom.length) + '</div>'
            + '<div class="notice">' + tt('A valid signature means the apps come from this publisher. Apps2Samsung does not review independent repositories.') + '</div>';
        else h += '<div class="notice">' + tt('Check that the key matches the one Apps2Samsung showed. A valid signature means the apps come from this publisher. Apps2Samsung has not reviewed them.') + '</div>';
        h += '<div class="sfoot"><div class="btns"><button class="btn primary grow f" data-k="srcyes" data-act="srcyes"' + (o.busy ? ' disabled' : '') + '>' + tt(o.busy ? 'Adding…' : c.known && c.movedFrom ? 'Take updates from there' : c.known ? 'Add again' : 'Add source') + '</button>'
            + '<button class="btn f" data-k="srcno" data-act="srcno" data-default>' + tt("Don’t add") + '</button></div><div class="hint">' + tt("RETURN does not add it.") + '</div></div>';
        return h;
    }
    function answerOffer(yes) {
        var o = offer;
        if (!o || o.busy) return;
        function finish(r) {
            offer = null; o.done(r);
            closeSheet(function () { renderPage(); focusFirst(); nextOffer(); });
        }
        if (!yes || !o.check) return finish({ url: o.src.url, repositoryId: o.src.repositoryId, added: false, error: o.error || 'declined on the TV' });
        o.busy = true; renderSheet();
        withUploadToken(function () {
            var b = {}; for (var k in o.src) if (o.src.hasOwnProperty(k)) b[k] = o.src[k];
            b.token = uploadToken;
            xhr('POST', '/sources/add', b, function (err, res) {
                if (err || !res || !res.ok) { o.busy = false; o.check = null; o.error = err ? err.message : (res && res.error) || tr('no answer from the service'); renderSheet(true); return; }
                if (ready) { ready.sources = res.sources || []; if (res.sourceOf) ready.sourceOf = res.sourceOf; }
                loadSources(false, function () { rebuild(); finish({ url: o.src.url, repositoryId: o.src.repositoryId, added: true, name: res.source && res.source.name }); });
            });
        });
    }

    // ---- backup and restore of TV-Store's own data (#146) -------------------------------------------
    // A firmware update or a reset wipes the TV, TV-Store's data with it. Settings has "Back up or
    // restore": the TV shows a code and the address of the service's backup page, a phone or PC
    // downloads one file there with that code (favorites, Settings, sources, the signing certificates
    // and the settings typed for apps), and sends it back after a reset. A file that came in waits in
    // the service until this screen has shown what it holds and Restore was pressed. Apps2Samsung
    // takes the same two steps through A2SStore.backup() and A2SStore.restore() (see below).
    var backupOffer = null;    // the code sheet: { busy } | { error } | { code, until, url, taken }
    var restore = null;        // the backup waiting in the service, from /uploads: { id, from, at, summary, otherTv }
    var seenRestore = null;    // the id this page already asked about
    var restoreState = null;   // { busy } | { error } | { done: what the service put back }
    var restoreWaiters = {};   // id -> { resolve, at }, for A2SStore.restore
    // What this screen keeps itself (its localStorage); the service adds what it keeps.
    function pageState() { return { settings: settings, pins: pins, certChoice: certChoice, movedSeen: movedSeen, variants: installedFile, webVersions: installedWeb, apps: installedApp }; }
    function backupMeta() { return { version: VERSION, device: device }; }
    // The service gives a device on the LAN the backup without keys by itself (GET /backup/public,
    // #149), and this screen's part of it lives in this screen's storage: hand it over when
    // TV-Store starts and whenever one of its parts is saved. The service keeps the last one.
    var pageHandTimer = null;
    function handPage() {
        if (pageHandTimer) return;
        pageHandTimer = setTimeout(function () {
            pageHandTimer = null;
            withUploadToken(function () { if (!uploadTokenError) xhr('POST', '/backup/page', { token: uploadToken, page: pageState(), app: backupMeta() }, function () {}); });
        }, 1000);
    }
    function backupBlock() {
        return '<div class="vhead"><span class="t">' + tt("Backup") + '</span><span class="h">' + tt("For after a reset or a firmware update") + '</span></div><div class="opts">'
            + '<div class="opt f" tabindex="0" data-k="backupopen" data-act="backupopen"><div class="ot"><div class="ont">' + tt("Back up or restore") + '</div>'
            + '<div class="oh">' + tt('Your pinned apps, these Settings, the sources, the signing certificates and the settings you typed for apps, as one file on your phone or PC. Send it back here when the TV was wiped.') + '</div></div>' + CHEV + '</div></div>';
    }
    function openBackup() {
        backupOffer = { busy: true };
        sheet = { mode: 'backup' }; renderSheet(true);
        withUploadToken(function () {
            if (!sheet || sheet.mode !== 'backup') return;
            if (uploadTokenError) { backupOffer = { error: tr('TV-Store could not read its key on this TV ({0}), so it cannot hand out a backup here.', uploadTokenError) }; renderSheet(true); return; }
            xhr('POST', '/backup/offer', { token: uploadToken, page: pageState(), app: backupMeta() }, function (err, res) {
                if (!sheet || sheet.mode !== 'backup') return;
                backupOffer = err || !res || !res.ok ? { error: tr('Could not start a backup: {0}', (err ? err.message : (res && res.error) || tr('no answer from the service'))) } : { code: res.code, until: res.until, url: res.url };
                renderSheet(true);
            });
        });
    }
    // The code is void once its sheet is gone.
    function endBackupOffer() {
        if (backupOffer && backupOffer.code && !backupOffer.taken) xhr('POST', '/backup/offer', { token: uploadToken, close: true }, function () {});
        backupOffer = null;
    }
    function backupToSettings() { endBackupOffer(); sheet = { mode: 'settings' }; renderSheet(); focusKey('backupopen'); }
    function backupExpired() { return !!(backupOffer && backupOffer.until && Date.now() > new Date(backupOffer.until).getTime()); }
    function backupHtml() {
        var o = backupOffer || {}, close = '<button class="btn f" data-k="backupclose" data-act="backupclose">' + tt("Back to Settings") + '</button>';
        var h = '<div class="shd"><div style="min-width:0"><div class="nm">' + tt("Back up or restore") + '</div><div class="mt">' + tt("TV-Store’s own data, as a file on your phone or PC") + '</div></div></div>';
        if (o.busy) return h + '<div class="waiting" style="margin-top:22px"><span class="spin"></span>' + tt("Asking the service for a code…") + '</div><div class="sfoot"><div class="btns">' + close.replace('class="btn f"', 'class="btn grow f" data-default') + '</div></div>';
        if (o.error) return h + '<div class="notice bad">' + esc(o.error) + '</div><div class="sfoot"><div class="btns"><button class="btn primary grow f" data-k="backupnew" data-act="backupnew" data-default>' + tt("Try again") + '</button>' + close + '</div></div>';
        if (o.taken) return h + '<div class="notice info">' + tt('The backup was downloaded by {0}. Keep the file somewhere safe: with the signing certificates in it, whoever has it can sign apps as you.', o.taken.from) + '</div>'
            + '<div class="sfoot"><div class="btns"><button class="btn primary grow f" data-k="backupclose" data-act="backupclose" data-default>' + tt("Done") + '</button><button class="btn f" data-k="backupnew" data-act="backupnew">' + tt("New code") + '</button></div></div>';
        if (backupExpired()) return h + '<div class="notice">' + tt("The code ran out. A code is good for ten minutes and for one download.") + '</div>'
            + '<div class="sfoot"><div class="btns"><button class="btn primary grow f" data-k="backupnew" data-act="backupnew" data-default>' + tt("New code") + '</button>' + close + '</div></div>';
        var u = o.url || (tvIp ? 'http://' + tvIp + ':8077/backup' : '');
        h += '<div class="qrrow">' + (u ? qr(u + '#code=' + o.code, 170) : '') + '<div><b>' + tt("Type this code on the backup page") + '</b><span class="bcode">' + esc(o.code.slice(0, 3) + ' ' + o.code.slice(3)) + '</span>'
            + '<span>' + (u ? th('Scan with your phone, or open {0} on a computer in the same network.', '<span class="mono">' + esc(u) + '</span>') + ' ' : '') + tt('Good for one download, until {0}.', whenOf(o.until).replace(/^.* /, '')) + '</span></div></div>';
        h += '<div class="notice info">' + tt('The file holds your pinned apps, the Settings, the sources, the signing certificates with their keys and the settings you typed for apps. The page can leave the certificates and the apps’ settings out.') + '</div>'
            + '<div class="notice info">' + tt('To restore, send a backup file from that same page. TV-Store shows here what it holds and asks before it puts anything back.') + '</div>';
        return h + '<div class="sfoot"><div class="btns">' + close.replace('class="btn f"', 'class="btn grow f" data-default') + '<button class="btn f" data-k="backupnew" data-act="backupnew">' + tt("New code") + '</button></div><div class="hint">' + tt("The code stops working when this screen closes.") + '</div></div>';
    }
    function restoreHtml() {
        var st = restoreState || {}, r = restore, m = r && r.summary;
        if (st.done) {
            var d = st.done, got = [];
            if (d.certificates) got.push(tr(d.certificates === 1 ? '{0} signing certificate' : '{0} signing certificates', d.certificates));
            if (d.sources) got.push(tr(d.sources === 1 ? '{0} source' : '{0} sources', d.sources));
            if (d.userSettings) got.push(tr(d.userSettings === 1 ? 'the settings of {0} app' : 'the settings of {0} apps', d.userSettings));
            got.push(tr('your pinned apps and Settings'));
            var again = d.sourcesReenter || [];
            return '<div class="shd"><div style="min-width:0"><div class="nm">' + tt("Restored") + '</div><div class="mt">' + tt("TV-Store starts again to show it") + '</div></div></div>'
                + '<div class="notice info">' + tt(armed() || d.certificates ? 'Back on this TV: {0}.' : 'Back on this TV: {0}. The backup held no signing certificates: in Apps2Samsung, pick this TV, open TV-Store and press Arm TV-Store once.', got.join(', ')) + '</div>'
                + (again.length ? '<div class="notice">' + tt(again.length === 1 ? 'Not added: {0}. The backup left out the key in its address, so send it to this TV again with Send sources to TV in Apps2Samsung.' : 'Not added: {0}. The backup left out the key in their addresses, so send them to this TV again with Send sources to TV in Apps2Samsung.', again.map(function (x) { return x.name + ' (' + x.domain + ')'; }).join(', ')) + '</div>' : '')
                + '<div class="sfoot"><div class="btns"><button class="btn primary grow f" data-k="restoredone" data-act="restoredone" data-default>' + tt("Start TV-Store again") + '</button></div></div>';
        }
        if (!r) return '<div class="shd"><div><div class="nm">' + tt("Nothing waiting") + '</div><div class="mt">' + tt("The backup is no longer on the TV.") + '</div></div></div>'
            + '<div class="sfoot"><div class="btns"><button class="btn grow f" data-k="close" data-act="close" data-default>' + tt("Back to the store") + '</button></div></div>';
        var h = '<div class="shd"><div style="min-width:0"><div class="nm">' + tt("Restore this backup?") + '</div><div class="mt">' + esc(m.madeAt ? tr('Sent from {0} · made {1}', r.from, whenOf(m.madeAt)) : tr('Sent from {0}', r.from)) + '</div></div></div>';
        var certText = !m.secrets ? tr('left out of this backup') : m.certificates.length ? m.certificates.map(function (c) { return c.name + (c.level === 'partner' || c.level === 'public' ? ' (' + levelName(c.level) + ')' : ''); }).join(', ') : tr('none');
        h += '<div class="table kv">'
            + (m.tv || m.tvStore ? '<div class="trow"><span class="k">' + tt("Made on") + '</span><span class="v">' + esc((m.tv || tr('a TV')) + (m.tvStore ? ' · TV-Store v' + m.tvStore : '')) + '</span></div>' : '')
            + '<div class="trow"><span class="k">' + tt("Pinned apps") + '</span><span class="v">' + m.pins + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Settings") + '</span><span class="v">' + tt(m.settings ? 'the switches as they were' : 'none') + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Sources") + '</span><span class="v">' + esc(m.sources.length ? m.sources.map(function (x) { return x.name + ' (' + x.domain + ')'; }).join(', ') : tr('none')) + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Signing certificates") + '</span><span class="v">' + esc(certText) + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Settings typed for apps") + '</span><span class="v">' + esc(!m.secrets ? tr('left out of this backup') : m.userSettings ? tr(m.userSettings === 1 ? '{0} app' : '{0} apps', m.userSettings) : tr('none')) + '</span></div></div>';
        var reenter = m.sourcesReenter || [];
        if (reenter.length) h += '<div class="notice">' + tt(reenter.length === 1 ? 'One source is not in this backup with a full address: {0}. The address held a key, which a backup made without anybody at the TV leaves out. After the restore, send it to this TV again with Send sources to TV in Apps2Samsung.' : '{1} sources are not in this backup with a full address: {0}. The address held a key, which a backup made without anybody at the TV leaves out. After the restore, send them to this TV again with Send sources to TV in Apps2Samsung.', reenter.map(function (x) { return x.name + ' (' + x.domain + ')'; }).join(', '), reenter.length) + '</div>';
        if (st.error) h += '<div class="notice bad">' + tt('Could not restore it: {0}', st.error) + '</div>';
        if (r.otherTv && m.secrets && m.certificates.length) h += '<div class="notice">' + tt('This backup was made on another TV. A signing certificate only installs on the TVs it lists; Settings shows per certificate whether it covers this one.') + '</div>';
        h += '<div class="notice">' + tt(m.sources.length || m.certificates.length ? 'Restore it only if the file is yours: its sources and certificates decide what TV-Store installs and signs, and are added without another question.' : 'Restore it only if the file is yours.') + '</div>'
            + '<div class="notice info">' + tt('What this TV has stays. Certificates, sources and pinned apps are added to those here; the Settings switches and the settings typed for apps become the backup’s.') + '</div>';
        return h + '<div class="sfoot"><div class="btns"><button class="btn primary grow f" data-k="restoreyes" data-act="restoreyes"' + (st.busy ? ' disabled' : '') + '>' + tt(st.busy ? 'Restoring…' : 'Restore') + '</button>'
            + '<button class="btn f" data-k="restoreno" data-act="restoreno" data-default' + (st.busy ? ' disabled' : '') + '>' + tt("Don’t restore") + '</button></div><div class="hint">' + tt("RETURN does not restore it.") + '</div></div>';
    }
    // The screen's part of a backup, into its storage: added to what is here, the switches replaced.
    function storeRestored(p) {
        var k;
        function put(key, v) { try { window.localStorage.setItem(key, JSON.stringify(v)); } catch (e) {} }
        if (p.settings) { for (k in p.settings) if (p.settings.hasOwnProperty(k) && settings.hasOwnProperty(k) && typeof p.settings[k] === typeof settings[k]) settings[k] = p.settings[k]; saveSettings(); }
        if (p.pins) { p.pins.forEach(function (e) { if (!pins.some(function (q) { return q.key === e.key && q.file === e.file; })) pins.push({ key: e.key, file: e.file }); }); savePins(); }
        if (p.certChoice) { for (k in p.certChoice) if (p.certChoice.hasOwnProperty(k) && !certChoice.hasOwnProperty(k)) certChoice[k] = p.certChoice[k]; put(CERT_CHOICE_KEY, certChoice); }
        if (p.movedSeen) { p.movedSeen.forEach(function (u) { if (movedSeen.indexOf(u) < 0) movedSeen.push(u); }); put(MOVED_SEEN_KEY, movedSeen); }
        if (p.variants) { for (k in p.variants) if (p.variants.hasOwnProperty(k) && !installedFile.hasOwnProperty(k)) installedFile[k] = p.variants[k]; put(VARIANTS_KEY, installedFile); }
        if (p.webVersions) { for (k in p.webVersions) if (p.webVersions.hasOwnProperty(k) && !installedWeb.hasOwnProperty(k)) installedWeb[k] = p.webVersions[k]; saveWeb(); }
        if (p.apps) { for (k in p.apps) if (p.apps.hasOwnProperty(k) && !installedApp.hasOwnProperty(k)) installedApp[k] = p.apps[k]; saveApps(); }
    }
    function restoreAnswered(id, out) { var w = restoreWaiters[id]; if (w) { delete restoreWaiters[id]; w.resolve(out); } }
    function answerRestore(yes) {
        var r = restore;
        if (restoreState && (restoreState.busy || restoreState.done)) return;
        if (!yes || !r) {
            if (r) { xhr('POST', '/backup/discard', { token: uploadToken, id: r.id }, function () {}); restoreAnswered(r.id, { ok: true, restored: false, error: 'declined on the TV' }); }
            restore = null; restoreState = null;
            closeSheet(); return;
        }
        restoreState = { busy: true }; renderSheet();
        withUploadToken(function () {
            xhr('POST', '/backup/apply', { token: uploadToken, id: r.id, installed: Object.keys(installed) }, function (err, res) {
                if (err || !res || !res.ok) { restoreState = { error: err ? err.message : (res && res.error) || tr('no answer from the service') }; renderSheet(true); return; }
                storeRestored(res.page || {});
                restoreState = { done: res.applied || {} }; restore = null;
                restoreAnswered(r.id, { ok: true, restored: true, applied: res.applied || {} });
                renderSheet(true);
            });
        });
    }
    // The 3 s tick: what /uploads says about the code and about a backup that waits.
    function backupTick(res) {
        if (sheet && sheet.mode === 'backup' && backupOffer && backupOffer.code) {
            if (res.backup && res.backup.taken && !backupOffer.taken) { backupOffer.taken = res.backup.taken; renderSheet(true); }
            else if (backupExpired() && !backupOffer.ranOut) { backupOffer.ranOut = true; renderSheet(true); }
        }
        if (restoreState && (restoreState.busy || restoreState.done)) return false;
        var was = restore; restore = res.restore || null;
        // A request of Apps2Samsung's whose backup is no longer the one waiting gets its answer.
        for (var id in restoreWaiters) if (restoreWaiters.hasOwnProperty(id) && (!restore || restore.id !== id) && Date.now() - restoreWaiters[id].at > 10000) restoreAnswered(id, { ok: true, restored: false, error: 'the backup is no longer waiting on the TV' });
        var free = !sheet || sheet.mode === 'backup' || sheet.mode === 'settings';
        if (restore && restore.id !== seenRestore && free && !loading && !problem) {
            seenRestore = restore.id; restoreState = null;
            if (sheet && sheet.mode === 'backup') endBackupOffer();
            if (sheet) { sheet = { mode: 'restore' }; renderSheet(true); } else openSheet({ mode: 'restore' });
            return true;
        }
        if (sheet && sheet.mode === 'restore' && (!!was !== !!restore || (was && restore && was.id !== restore.id))) { restoreState = null; renderSheet(true); }
        return false;
    }

    // A QR code as an <img> (qrcode.js, GIF data URL: old TV engines show that fine), on a white tile.
    function qr(text, px) {
        try {
            var q = qrcode(0, 'M'); q.addData(text); q.make();
            var n = q.getModuleCount(), cell = Math.max(2, Math.floor(px / (n + 8)));
            return '<span class="qr"><img alt="" src="' + q.createDataURL(cell, cell * 4) + '" style="width:' + px + 'px;height:' + px + 'px"></span>';
        } catch (e) { return ''; }
    }
    // The address of the connection the TV is using, once Tizen said which one that is; the service
    // gets it (ownaddr.js there picks the address the QR codes carry) when it is known and when it changes.
    function activeIp() {
        var ip = tvNetType === 'WIFI' ? tvIps.WIFI_NETWORK : tvNetType === 'ETHERNET' ? tvIps.ETHERNET_NETWORK : '';
        if (ip) tvIp = ip;
        syncAddress();
    }
    function syncAddress() {
        var ip = tvNetType === 'WIFI' ? tvIps.WIFI_NETWORK : tvNetType === 'ETHERNET' ? tvIps.ETHERNET_NETWORK : '';
        if (!ready || !ip || ip === addrSent) return;
        addrSent = ip;
        xhr('POST', '/address', { ip: ip }, function (err, res) {
            if (err || !res || !res.ok) { addrSent = ''; return; }
            if (ready) { ready.ownIp = res.ownIp; ready.otherIps = res.otherIps || []; ready.logUrl = res.ownIp ? 'http://' + res.ownIp + ':8077/log.txt' : null; }
        });
    }
    // The TV's address for a phone or PC: what the service picked, else what Tizen told this page.
    function ownIpNow() { return ready && ready.ownIp && ready.ownIp !== 'null' ? ready.ownIp : tvIp; }
    // A TV with more than one address: the others, for when the code does not open. path as in '/log.txt'.
    function otherAddresses(path) {
        var ip = ownIpNow(), others = ((ready && ready.otherIps) || []).filter(function (a) { return a && a !== ip; }).slice(0, 3);
        if (!others.length) return '';
        return ' ' + th('Does not open? This TV has more than one address: try {0}.', others.map(function (a) { return '<span class="mono">' + esc('http://' + a + ':8077' + path) + '</span>'; }).join(' ' + tt('or') + ' '));
    }
    function logUrl() { var ip = ownIpNow(); return ip ? 'http://' + ip + ':8077/log.txt' : ''; }
    // The log, for a bug report: scan it with a phone, or type the address on a PC in the same network.
    function logBlock() {
        var u = logUrl();
        if (!u) return '<div class="qrrow"><div><b>' + tt("The TV-Store log") + '</b><span>' + tt('This TV has no network address right now, so there is no code to scan. Connect the TV to your network and open Settings again.') + '</span></div></div>';
        return '<div class="qrrow">' + qr(u, 120) + '<div><b>' + tt("The TV-Store log") + '</b><span>' + th('Scan with your phone, or open {0} on a computer in the same network. Attach it to a bug report.', '<span class="mono">' + esc(u) + '</span>') + otherAddresses('/log.txt') + '</span></div></div>';
    }

    // ---- the service ------------------------------------------------------------------------------
    function xhr(method, path, bodyObj, cb, base, timeout) {
        var r = new XMLHttpRequest(); r.open(method, (base || BASE) + path, true); r.timeout = timeout || 180000;
        r.onreadystatechange = function () {
            if (r.readyState !== 4) return;
            var body = null; try { body = JSON.parse(r.responseText); } catch (e) {}
            if (r.status === 200 || r.status === 400) return body ? cb(null, body) : cb(new Error(tr('the service sent no JSON')));
            if (r.status === 0) return cb(new Error(tr('service unreachable')));
            var failed = new Error(body && body.error ? body.error : 'HTTP ' + r.status);
            failed.code = body && body.code;
            cb(failed);
        };
        r.ontimeout = function () { cb(new Error(tr('the service did not answer in time'))); };
        if (bodyObj) { r.setRequestHeader('Content-Type', 'application/json'); r.send(JSON.stringify(bodyObj)); } else r.send();
    }

    // Launches the service and waits for its /ping. When it never answers, the error says why: the
    // platform refused the launch (with its reason), or the launch went through but nothing listens.
    // The first start after an install is slow: the platform answered nothing within 7.5 s on a
    // 2019 set (#881) and the service was up later. So wait 30 s, and launch again after 10 s in
    // case the first request was dropped.
    // Tizen 9 and later start a web service through the Service class of the wrt:service module.
    // Only there is the module loaded, from a script added here, so older TVs run none of this and
    // start the service as before. A module that never answers (3 s) falls back to the old start.
    function platformMajor() {
        try { return parseInt(tizen.systeminfo.getCapability('http://tizen.org/feature/platform.version'), 10) || 0; }
        catch (e) { return 0; }
    }
    function withWrtService(cb) {
        if (platformMajor() < 9) return cb();
        var done = false;
        function once() { if (done) return; done = true; window.removeEventListener('a2s-wrt-service', once); cb(); }
        window.addEventListener('a2s-wrt-service', once);
        setTimeout(once, 3000);
        try {
            var s = document.createElement('script');
            s.type = 'module';
            s.text = "import { Service } from 'wrt:service'; window.a2sService = Service; window.dispatchEvent(new Event('a2s-wrt-service'));";
            s.onerror = once;
            document.body.appendChild(s);
        } catch (e) { once(); }
    }

    function startService(cb) {
        var launch = 'pending';
        // Through an app control first, as TizenBrew starts its service (which comes up on Tizen 10),
        // and plain launch when the platform refuses that.
        function go() {
            var id;
            try { id = tizen.application.getCurrentApplication().appInfo.id.split('.')[0] + '.sdbservice'; }
            catch (e) { launch = 'launch failed (' + (e.name ? e.name + ': ' + e.message : e) + ')'; return; }
            // Tizen 9/10 start a web service only through wrt:service (loaded by withWrtService).
            if (typeof window.a2sService === 'function') {
                try {
                    var started = new window.a2sService(id).start();
                    if (started && typeof started.then === 'function') started.then(function () { launch = 'ok'; }, function (e) { launch = 'launch failed (wrt:service: ' + (e && e.message || e) + ')'; });
                    else launch = 'ok';
                    return;
                } catch (e) { launch = 'launch failed (wrt:service: ' + (e && e.message || e) + ')'; }
            }
            function plain(why) {
                try {
                    tizen.application.launch(id,
                        function () { launch = 'ok'; },
                        function (e) { launch = 'launch failed (' + why + '; ' + e.name + ': ' + e.message + ')'; });
                } catch (e) { launch = 'launch failed (' + why + '; ' + (e.name ? e.name + ': ' + e.message : e) + ')'; }
            }
            try {
                tizen.application.launchAppControl(new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/service'), id,
                    function () { launch = 'ok'; },
                    function (e) { plain('app control: ' + e.name); });
            } catch (e) { plain('app control: ' + (e.name || e)); }
        }
        // Asked first, started only when nothing answers. On a 2026 set (Tizen 10) start() for a
        // service that an earlier TV-Store screen started never answered, and after that this page
        // could not start the new one either, once the old one had ended itself (RESTARTING).
        var tries = 0, found = false, started = false;
        function candidates() {
            var c = [BASE];
            if (tvIp) c.push('http://' + tvIp + ':8077');
            c.push('http://127.0.0.1:8077');
            return c.filter(function (x, i) { return c.indexOf(x) === i; });
        }
        (function poll() {
            var list = candidates(), left = list.length, last = {}, leaving = false;
            list.forEach(function (base) {
                xhr('GET', '/ping', null, function (err, res) {
                    if (found) return;
                    if (!err) { found = true; BASE = base; return cb(null, res); }
                    last[base] = err.message;
                    if (err.code === 'RESTARTING') leaving = true;
                    if (--left) return;
                    tried = list.map(function (x) { return x.replace(/^http:\/\//, '') + ': ' + last[x]; });
                    if (!leaving && !started) { started = true; withWrtService(go); }
                    if (tries === 33 && launch !== 'ok') go();
                    if (++tries > 100) {
                        if (launch === 'ok') return cb(new Error(tr('Launched, but nothing answers on port 8077.')));
                        if (launch === 'pending') return cb(new Error(tr('The TV never answered the request to start it.')));
                        return cb(new Error(launch));
                    }
                    setTimeout(poll, 300);
                }, base, 2500);
            });
        })();
    }

    // The upload token (#30): the service writes it into the package's private data folder at
    // every start, and only TV-Store's own page can read that folder, so only this screen can
    // confirm an upload. Read fresh before each use: the service may have restarted since.
    function withUploadToken(cb) {
        function got(t) { t = String(t || '').trim(); if (t) { uploadToken = t; uploadTokenError = null; } else uploadTokenError = tr('empty token file'); cb(); }
        function failed(e) { uploadTokenError = (e && e.message) || String(e || tr('cannot read wgt-private')); cb(); }
        try {
            tizen.filesystem.resolve('wgt-private', function (dir) {
                try { dir.resolve('.a2s-upload-token').readAsText(got, failed, 'UTF-8'); } catch (e) { failed(e); }
            }, failed, 'r');
        } catch (e) { failed(e); }
    }

    // What the platform says is installed: packageId -> version. Empty off a TV.
    function readInstalled(cb) {
        try {
            tizen.application.getAppsInfo(function (infos) {
                var map = {};
                appIds = {}; tvNames = {}; tvIcons = {}; platformApps = [];
                for (var i = 0; i < infos.length; i++) {
                    var p = infos[i].packageId;
                    if (p) { map[p] = infos[i].version || ''; var n = tvNames[p] || (tvNames[p] = []); if (infos[i].name && n.indexOf(infos[i].name) < 0) n.push(infos[i].name); }
                    if (infos[i].id) appIds[infos[i].id] = true;
                    if (infos[i].id) platformApps.push({ id: infos[i].id, pkg: p || '', name: infos[i].name || '', version: infos[i].version || '', icon: String(infos[i].iconPath || '') });
                    var ip = infos[i].id ? fileUrl(infos[i].iconPath) : '';
                    if (ip) tvIcons[infos[i].id] = ip;
                }
                queueThumbs();
                cb(map);
            }, function () { cb({}); });
        } catch (e) { cb({}); }
    }

    // A path on the TV as an address an <img> takes; '' for anything that is not an absolute path.
    function fileUrl(p) {
        p = typeof p === 'string' ? p : '';
        return /^file:\/\/\//.test(p) ? p : p.charAt(0) === '/' ? 'file://' + encodeURI(p) : '';
    }

    function readDevice() {
        // "4.0", "6.5", "10.0": what the apps' required_version is held against (#47).
        try { var pv = /^\s*(\d+(?:\.\d+)?)/.exec(String(tizen.systeminfo.getCapability('http://tizen.org/feature/platform.version') || '')); if (pv) tvTizen = pv[1]; } catch (e) {}
        ['ETHERNET_NETWORK', 'WIFI_NETWORK'].forEach(function (t) {
            try { tizen.systeminfo.getPropertyValue(t, function (n) { if (n && n.ipAddress) { tvIps[t] = n.ipAddress; if (!tvIp) tvIp = n.ipAddress; activeIp(); } }, function () {}); } catch (e) {}
        });
        // Which of the two is in use: a TV on Wi-Fi can still report an address for its cable adapter.
        try { tizen.systeminfo.getPropertyValue('NETWORK', function (n) { tvNetType = String((n && n.networkType) || '').toUpperCase(); activeIp(); }, function () {}); } catch (e) {}
        // Free space, for the store in a browser (#101): the internal storage's available bytes.
        readStorage();
        try { if (window.webapis && webapis.productinfo && webapis.productinfo.getDuid) tvDuid = String(webapis.productinfo.getDuid() || '').trim(); } catch (e) {}
        try {
            tizen.systeminfo.getPropertyValue('BUILD', function (b) {
                device = b && b.model ? b.model : '';
                handPage();
                renderFoot();
            }, function () {});
        } catch (e) {}
    }

    // ---- the catalog ------------------------------------------------------------------------------
    function variant(label, file, url, version, appId, packageId, tizen, certLevel, icon, webVersion) {
        return { label: label || file.replace(/\.(wgt|tpk)$/i, ''), file: file, url: url, version: version || '', appId: appId || '', packageId: packageId || '', tizen: tizen || '',
                 certLevel: String(certLevel || '').toLowerCase() === 'partner' ? 'partner' : '', icon: icon || '', webVersion: webOf(webVersion) };
    }
    // The catalog's web_version (#124), on Jellyfin builds only: the jellyfin-web version inside.
    // Anything that is not a plain version is left out, and the build compares as before.
    function webOf(w) { return typeof w === 'string' && /^\d+(?:\.\d+){0,3}$/.test(w) ? w : ''; }
    // The version a build is shown and compared with: its web_version when the catalog gives one.
    function verOf(v) { return v.webVersion || v.version; }
    // The icon a package file names in the catalog (#66), as the lower-case hex SHA-256 the service
    // serves it under (GET /icon/<hash>): only with its hash, the service shows nothing else.
    function iconOf(a) {
        var m = /^sha256:([0-9a-fA-F]{64})$/.exec((a && a.icon_digest) || '');
        return m && a.icon ? m[1].toLowerCase() : '';
    }
    // Whether this TV can run a build that asks for Tizen v.tizen ("6.0"): yes when either side is
    // unknown; the service checks the package itself and the TV has the last word (#47).
    function fits(v) { return !tvTizen || !v.tizen || !newer(v.tizen, tvTizen); }
    // The lowest Tizen any build of the app asks for, '' when no build says.
    function lowestTizen(x) { var low = ''; x.variants.forEach(function (v) { if (v.tizen && (!low || newer(low, v.tizen))) low = v.tizen; }); return low; }
    // No build of the app runs on this TV.
    function tooNew(x) { return !!tvTizen && x.variants.length > 0 && !x.variants.some(fits); }

    function ownerOf(repoOrUrl) {
        var m = /(?:repos\/)?([^\/]+)\/[^\/]+(?:\/releases)?$/.exec(String(repoOrUrl || '').replace(/^https?:\/\/[^\/]+\//, ''));
        return m ? m[1] : '';
    }

    // Beta versions (#168). A build's beta as the catalog has it: { url, version, tizen }, or null
    // when it cannot be offered: no download, no hash to check it against, no version to compare,
    // not newer than the stable version, or a package id of its own (it would land next to the
    // app instead of over it). It is installed as the stable file, over it; the stable version
    // installed again goes back.
    function betaInfo(v, url, version, packageId, tizen, hashed) {
        if (typeof url !== 'string' || !url || !hashed || typeof version !== 'string' || !newer(version, v.version)) return null;
        if (packageId && v.packageId && packageId !== v.packageId) return null;
        return { url: url, version: version, tizen: typeof tizen === 'string' && tizen ? tizen : v.tizen };
    }
    // The beta that may be offered for a build: only with "Show beta versions" on, and when this TV runs it.
    function betaOf(v) { return settings.showBeta && v && v.beta && !v.webVersion && !v.upload && fits({ tizen: v.beta.tizen }) ? v.beta : null; }
    // Whether the version on the TV is from the build's beta line: the beta itself, or a version
    // ahead of the stable one and behind the beta (an earlier beta). The update check is then with
    // the beta. A TV on the stable version, or behind it, is never offered a beta as an update.
    function onBeta(v, b, have) {
        if (!b || !have) return false;
        if (!newer(have, b.version) && !newer(b.version, have)) return true;
        return newer(have, v.version) && newer(b.version, have);
    }
    // src: { id, name } of an independent repository (#82); none for the official catalog.
    function build(cat, src) {
        var out = [], byKey = {}, sid = src ? src.id : 'official';
        function app(key, name, category, description, author) {
            if (src) key = 'r:' + src.id + ':' + key;
            if (!byKey[key]) {
                byKey[key] = { key: key, name: name, category: knownCategory(category), description: description || '', author: author || '',
                               variants: [], needsHead: null, adult: false, root: false, partner: false, icon: '', source: sid, sourceName: src ? src.name : tr('Official'),
                               added: '', dates: [] };
                out.push(byKey[key]);
            }
            return byKey[key];
        }
        (cat.providers || []).forEach(function (p) {
            if (p.ok === false) return;
            var rel = (p.releases || [])[0]; if (!rel) return;
            var assets = (rel.assets || []).filter(function (a) { return /\.(wgt|tpk)$/i.test(a.name); });
            var byFile = {}; assets.forEach(function (a) { byFile[a.name] = a; });
            var betaByName = {}; (Array.isArray(rel.beta_assets) ? rel.beta_assets : []).forEach(function (a) { if (a && a.name && !betaByName[a.name]) betaByName[a.name] = a; });

            if (p.catalog && p.catalog.apps) {
                // The community bundle: the catalog is the truth, the release gives the download.
                p.catalog.apps.forEach(function (e) {
                    var a = byFile[e.file]; if (!a) return;
                    var v = variant(e.variant, e.file, a.browser_download_url, e.version || a.package_version, e.app_id || a.app_id, e.package_id || a.package_id, e.required_version || a.required_version, e.cert_level || p.cert_level, iconOf(a), a.web_version);
                    var x = app('c:' + (e.group || e.name), e.group || e.name, e.category, e.description, ownerOf(e.repo));
                    v.app = x;
                    // The bundle's beta of this file: "<file>.beta" among the release's beta files.
                    var bb = e.beta, ba = bb && typeof bb === 'object' && bb.file === e.file + '.beta' ? betaByName[bb.file] : null;
                    if (ba) v.beta = betaInfo(v, ba.browser_download_url, bb.version, bb.package_id, bb.required_version, /^(?:sha256:)?[0-9a-fA-F]{64}$/.test(bb.sha256 || '') || !!ba.digest);
                    var mt = e.moved_to;
                    if (!src && mt && /^https:\/\/[^\s\/@:]+(?::\d+)?\/\S*[.]signed$/.test(mt.url || '') && /^[0-9a-f]{64}$/.test(mt.fingerprint || '')) v.movedTo = x.movedTo = { url: mt.url, fingerprint: mt.fingerprint };
                    x.variants.push(v);
                    v.owner = ownerOf(e.repo);
                    if (v.icon && !x.icon) x.icon = v.icon;
                    if (v.certLevel === 'partner') x.partner = true;
                    if (e.adult) x.adult = true;
                    v.price = priceOf(e.flags);
                    if (v.price === 'paid' || (v.price && !x.price)) x.price = v.price;
                    if (!src) x.dates.push(addedOf(e.added));
                    var root = (e.flags || []).indexOf('root') >= 0;
                    if (root) x.root = true;
                    if (root) v.needsHead = 'gains root on the TV and needs Host PC IP changed afterwards';
                    // Settings (user_settings): the official catalog's are typed on a phone or PC at
                    // TV-Store's own page and written in by the service; a repository's stay for Apps2Samsung.
                    else if (e.user_settings && src) v.needsHead = 'asks for settings before it installs';
                    if (e.user_settings && !src && !v.needsHead) v.settings = settingsInfo(e.user_settings);
                    else if (HEAD_ONLY.test(e.file)) v.needsHead = 'is configured by Apps2Samsung while it installs';
                    else if (!a.digest) v.needsHead = NO_HASH;
                });
                return;
            }

            // A repository's provider says what it is itself; the official ones are named here.
            var info = src ? { name: p.displayName || (p.buildInfo && p.buildInfo.name) || p.id, category: p.category, description: (p.buildInfo && p.buildInfo.description) || '' }
                : PROVIDERS[p.id] || { name: p.id, category: 'other', description: '' };
            var x = app('p:' + p.id, info.name, info.category, info.description, ownerOf(p.source_url || p.url) || (src && src.maintainer) || '');
            if (src && p.adult === true) x.adult = true;
            if (src && (p.flags || []).indexOf('root') >= 0) x.root = true;
            if (src) x.price = priceOf(p.flags);
            assets.forEach(function (a) {
                var v = variant(null, a.name, a.browser_download_url, a.package_version, a.app_id, a.package_id, a.required_version, p.cert_level, iconOf(a), a.web_version);
                v.app = x;
                v.price = x.price;
                if (a.beta && typeof a.beta === 'object') v.beta = betaInfo(v, a.beta.browser_download_url, a.beta.package_version, a.beta.package_id, a.beta.required_version, !!a.beta.digest);
                if (!a.digest) v.needsHead = NO_HASH;
                else if (x.root) v.needsHead = 'gains root on the TV and needs Host PC IP changed afterwards';
                x.variants.push(v);
                if (v.icon && !x.icon) x.icon = v.icon;
                if (v.certLevel === 'partner') x.partner = true;
            });
        });

        out = out.filter(function (x) { return x.variants.length > 0; });
        out.forEach(function (x) {
            // An app needs a head when every file of it does.
            var all = x.variants.every(function (v) { return !!v.needsHead; });
            x.needsHead = all ? x.variants[0].needsHead : null;
            x.sort = x.name.toLowerCase();
            x.ord = out.indexOf(x);
            // Added on the day its first file was: a new variant does not make an old app new. A
            // file without a date is an old one, and so is the app then.
            x.added = x.dates.length && x.dates.indexOf('') < 0 ? x.dates.slice().sort()[0] : '';
            delete x.dates;
        });
        return sortApps(out);
    }
    // By category, then name; the same app from two sources stays together, the official one first.
    function sortApps(list) {
        return list.sort(function (a, b) {
            var ca = CATEGORY_ORDER.indexOf(a.category), cb = CATEGORY_ORDER.indexOf(b.category);
            if (ca !== cb) return ca - cb;
            if (a.sort !== b.sort) return a.sort < b.sort ? -1 : 1;
            if ((a.source === 'official') !== (b.source === 'official')) return a.source === 'official' ? -1 : 1;
            // Two apps with one name (TizenTube and the group of its forks) stay in catalog order:
            // the sort of an older TV's browser does not keep equals in place by itself.
            if (a.ord !== b.ord) return a.ord - b.ord;
            return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
        });
    }
    // Recently added (#178). The community catalog says per file the day its app came into the
    // catalog (`added`, a UTC date as YYYY-MM-DD). The manifest providers and the repositories
    // have no such date and stay out.
    var RECENT = 10, NEW_DAYS = 14;
    function addedOf(d) { return typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + 'T00:00:00Z')) ? d : ''; }
    // The newest apps of a list, newest first and by name within a day. None when no app has a date.
    function recentlyAdded(list) {
        return list.filter(function (x) { return !!x.added; }).sort(function (a, b) {
            return a.added !== b.added ? (a.added < b.added ? 1 : -1) : a.sort !== b.sort ? (a.sort < b.sort ? -1 : 1) : 0;
        }).slice(0, RECENT);
    }
    // New: added in the 14 days before the catalog was signed. Counted from the catalog's own date,
    // not from the TV's: a TV's clock can be years off.
    function isNew(x) {
        var at = officialCat ? Date.parse(officialCat.generatedAt) : NaN;
        if (!x || !x.added || isNaN(at)) return false;
        return at - Date.parse(x.added + 'T00:00:00Z') < NEW_DAYS * 86400000;
    }
    // Every app: the official catalog's and those of each repository that verified (#82).
    function buildAll() {
        var all = officialCat ? build(officialCat) : [];
        sources.forEach(function (s) { if (s.manifest && s.enabled !== false) all = all.concat(build(s.manifest, { id: s.repositoryId, name: s.name, maintainer: s.maintainer })); });
        return sortApps(all);
    }
    function rebuild() { catalogApps = buildAll(); apps = visible(catalogApps); claims = null; }

    // ---- the catalog, kept current ------------------------------------------------------------------
    // The store used to show the catalog as it was when TV-Store opened, for as long as it stayed
    // open: days, on a TV that is only put to sleep. An app taken out of the catalog was still on
    // screen, and a new version was not. Now the 3 s tick asks the service again every ten minutes
    // (the service keeps its own copy that long) and after two when that failed. The screen is drawn
    // again only when something changed, and then only when no sheet is open and nobody is typing
    // in the search box; until then the change waits.
    var CATALOG_EVERY = 10 * 60 * 1000, CATALOG_RETRY = 2 * 60 * 1000;
    var catalogDue = 0, catalogBusy = false, catalogChanged = false;
    // What the store is built from, as one short string. The times a catalog was signed or fetched
    // are left out: the workflow signs again every half hour, mostly with the same apps in it.
    var CATALOG_TIMES = { generatedAt: 1, lastGeneratedAt: 1, lastOkAt: 1, lastErrorAt: 1 };
    function catalogState() {
        var t = JSON.stringify([officialCat, sources, pkgIds, removedIds, told, plugs.map(function (e) { return [e.id, e.on, e.plugin, e.script ? e.script.length : 0]; })], function (k, v) { return CATALOG_TIMES.hasOwnProperty(k) ? undefined : v; });
        return t.length + ':' + hashOf(t);
    }
    function useCatalog(cat) {
        var community = (cat.providers || []).filter(function (p) { return p.catalog && p.catalog.categories; })[0];
        if (community) applyCategories(community.catalog);
        officialCat = cat;
        catalogNewer = newerFormat(cat);
        catalogDue = Date.now() + CATALOG_EVERY;
    }
    // The texts in the TV's language, asked of the service: at the start, and with every catalog
    // after that, so a corrected text shows without closing TV-Store. The service answers at once
    // with what it has and says when it is still asking for the published file; then the page asks
    // once more a little later. Nothing new, a service that does not know the question, or no
    // language but English: the page stays as it is.
    var langBusy = false, langAgain = false;
    function showLang() {
        staticTexts(); renderHeader(); renderFoot();
        storeHtml = null; tvHtml = null;
        if (!loading && !problem) catalogChanged = true;   // drawn by showCatalog, when no sheet is in the way
        else renderPage();
    }
    function loadLang(cb) {
        if (!LANG || langBusy) return cb && cb();
        langBusy = true;
        var asked = LANG;
        xhr('GET', '/lang/' + asked, null, function (err, res) {
            langBusy = false;
            if (!err && res && res.ok && res.language === asked && asked === LANG) {
                var stamp = String(res.stamp || '');
                if (stamp !== LANG_STAMP) {
                    TEXTS = takeTexts(res.texts); LANG_STAMP = stamp;
                    try { window.localStorage.setItem(LANG_KEY, JSON.stringify({ language: LANG, stamp: stamp, texts: TEXTS })); } catch (e) {}
                    showLang();
                }
                if (res.checking && !langAgain) { langAgain = true; setTimeout(function () { loadLang(); }, 20000); }
            }
            if (cb) cb();
        }, null, 8000);
    }
    // The language of the TV's menus, which is what counts: the browser's own answer stood in for
    // it until the TV said. Another language than the texts are in drops them and asks again.
    function readLocale() {
        try {
            tizen.systeminfo.getPropertyValue('LOCALE', function (l) {
                if (!l || typeof l.language !== 'string' || !l.language) return;
                var code = langCode(l.language);
                TV_LANG = code;
                if (LANG_PICK || code === LANG) return;   // a language picked in Settings stays
                LANG = code; TEXTS = {}; LANG_STAMP = '';
                try { window.localStorage.removeItem(LANG_KEY); } catch (e) {}
                showLang();
                if (ready) loadLang();
            }, function () {});
        } catch (e) {}
    }
    function refreshCatalog() {
        if (catalogBusy) return;
        loadLang();
        catalogBusy = true;
        var before = catalogState();
        xhr('GET', '/catalog', null, function (err, cat) {
            // A catalog that does not come keeps the one on screen, and installing still checks.
            if (err || !cat || typeof cat !== 'object' || cat.ok === false) { catalogBusy = false; catalogDue = Date.now() + CATALOG_RETRY; return; }
            useCatalog(cat);
            loadSources(false, function () {
                catalogBusy = false;
                if (catalogState() !== before) catalogChanged = true;
                showCatalog();
            });
        }, null, 60000);
    }
    function showCatalog() {
        if (!catalogChanged || sheet || loading || problem || document.activeElement === searchEl) return;
        catalogChanged = false;
        var at = document.activeElement && document.activeElement.getAttribute('data-k');
        rebuild(); renderPage(); focusKey(at) || focusFirst();
    }
    // The repositories, verified by the service; cb() when they are in, or when there are none.
    function loadSources(fresh, cb) {
        xhr('GET', '/sources/catalog' + (fresh ? '?fresh=1' : ''), null, function (err, res) {
            if (!err && res && res.ok) {
                sources = res.sources || [];
                if (ready) ready.sources = sources.map(function (s) { var c = {}; for (var k in s) if (k !== 'manifest') c[k] = s[k]; return c; });
            }
            if (srcFilter !== 'all' && srcFilter !== 'official' && !sourceName(srcFilter, true)) srcFilter = 'all';
            // The rename ids follow the sources: a repository's files have them too (#84).
            xhr('GET', '/pkgids', null, function (err, res) {
                if (!err && res && res.ok && res.ids) { pkgIds = res.ids; told = res.told && typeof res.told === 'object' ? res.told : {}; claims = null; }
                if (!err && res && res.ok && res.removed && typeof res.removed === 'object') removedIds = res.removed;
                loadPlugins(fresh, cb);
            }, null, 30000);
        }, null, 120000);
    }
    // The package id build v has on this TV (#84): the one a rename gave its app when the TV has
    // that, else its own. Every build of the app with the same package id counts, since one build
    // can take over another's tile (a variant of the same group).
    // The derived id a head named for what is under package id p, held while the TV still has the
    // version the head saw there (a later install of another build changes it); else ''.
    function toldId(p) { var t = told.hasOwnProperty(p) ? told[p] : null; return t && t.id && installed.hasOwnProperty(p) && installed[p] === t.version ? t.id : ''; }
    function renamedOnTv(v) {
        if (!v || !v.packageId || !v.app) return '';
        var list = v.app.variants, p;
        for (var i = 0; i < list.length; i++) {
            var w = list[i], d = w.packageId === v.packageId ? pkgIds[w.url] : '';
            if (!d) continue;
            // A head said this file is what sits under another file's id.
            for (p in told) if (told.hasOwnProperty(p) && p !== d && p !== v.packageId && toldId(p) === d) return p;
            // The file's own derived id, unless a head said another file is there.
            if (d !== v.packageId && installed.hasOwnProperty(d) && (!toldId(d) || toldId(d) === d)) return d;
        }
        return '';
    }
    function tvPkg(v) { return renamedOnTv(v) || (v && v.packageId) || ''; }
    // The application id build v has on this TV: a rename keeps the part after the package id.
    function tvAppId(v) {
        var p = renamedOnTv(v);
        return p && v.appId && v.appId.indexOf(v.packageId + '.') === 0 ? p + v.appId.slice(v.packageId.length) : v.appId;
    }
    // App x is on the TV under an id of its own (#84), so the package's own id there is another app.
    function renamedApp(x, pkg) { return x.variants.some(function (v) { return v.packageId === pkg && !!renamedOnTv(v); }); }
    // Whether the TV has any source besides the official catalog: only then do cards say where an app comes from.
    function sourcesOn() { return !!(ready && ready.sources && ready.sources.some(function (s) { return s.enabled !== false; })); }
    function sourceName(id, strict) {
        if (!id || id === 'official') return tr('Official');
        var list = (ready && ready.sources) || sources;
        for (var i = 0; i < list.length; i++) if (list[i].repositoryId === id) return list[i].name || id;
        return strict ? '' : id;
    }
    // The source an installed package came from, as the service remembers it; none is the official catalog.
    function sourceOfPkg(pkg) { var m = ready && ready.sourceOf; return (m && m[pkg]) || 'official'; }
    function srcBadge(x) { return sourcesOn() ? badge(x.source === 'official' ? 'b-mute' : 'b-src', x.sourceName || sourceName(x.source)) : ''; }
    // The package of build v is on the TV, from another source than app x: that source's name, else ''.
    // moved_to (#82): where an official app moved, and what is left to do about it: { url, fingerprint,
    // domain, source (the repository when the TV has it), done (its updates come from there already) }.
    function hostOf(u) { var m = /^https?:\/\/([^\/:?#]+)/i.exec(String(u || '')); return m ? m[1].toLowerCase() : ''; }
    function movedInfo(x) {
        if (!x || !x.movedTo || x.source !== 'official') return null;
        var m = x.movedTo, src = null, v = x.variants[0];
        ((ready && ready.sources) || []).forEach(function (t) { if (t.url === m.url && t.fingerprint === m.fingerprint && t.enabled !== false) src = t; });
        return { url: m.url, fingerprint: m.fingerprint, domain: hostOf(m.url), source: src, done: !!(src && v.packageId && sourceOfPkg(tvPkg(v)) === src.repositoryId) };
    }
    var MOVED_SEEN_KEY = 'a2s.tvstore.movedseen';
    var movedSeen = (function () { try { var a = JSON.parse(window.localStorage.getItem(MOVED_SEEN_KEY)); return Array.isArray(a) ? a : []; } catch (e) { return []; } })();
    // Installed official apps that moved and still update from the official catalog, by repository URL.
    function movedGroups() {
        var by = {}, out = [];
        catalogApps.forEach(function (x) {
            var m = movedInfo(x);
            if (!m || m.done || !state(x).installed) return;
            if (!by[m.url]) { by[m.url] = { url: m.url, fingerprint: m.fingerprint, domain: m.domain, source: m.source, apps: [] }; out.push(by[m.url]); }
            by[m.url].apps.push(x);
        });
        return out;
    }
    function names(list) { var n = list.map(function (x) { return x.name; }); return n.length < 3 ? n.join(' and ') : n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1]; }
    function addMoved(url, fingerprint, label) {
        offerSource({ url: url, fingerprint: fingerprint, moved: true, name: label }, function () {});
    }

    // Apps the community catalog took out (#87): catalog.removed in the official catalog. They never
    // install and stay out of the store's sections and counts; an installed copy gets a row of its
    // own on the On the TV page, and a search for one says it is gone and why. The service matches
    // package ids (its own and the one a rename gave each file, which only it can derive) in /pkgids.
    var removedIds = {};       // package id -> { name, category, reason, note, since, appIds, derived }, from /pkgids
    var REMOVED_WHY = {
        'unlicensed-content': 'Removed: it ships streams or links to content it has no licence for.',
        'unlicensed-service': 'Removed: it\u2019s a client for a service without a licence for its content.',
        'unlicensed-game-data': 'Removed: it ships game data it may not redistribute.',
        'takedown': 'Removed after a copyright (DMCA) notice.',
        'superseded': 'Removed: replaced by another app in the catalog.',
        'upstream-gone': 'Removed: the developer took the project down.'
    };
    var REMOVED_KEEPS = 'Your installed copy keeps working, but it won\u2019t get updates.';
    function removedWhy(g) { return tr(REMOVED_WHY.hasOwnProperty(g.reason) ? REMOVED_WHY[g.reason] : 'Removed from the catalog.'); }
    function normName(n) { return String(n || '').replace(/\s+/g, ' ').trim().toLowerCase(); }
    // A package under the entry's own id is that app only when the TV has one of the entry's
    // application ids, or its name for the package fits the entry's (a fork can share another app's
    // id, #84); no name on either side counts as a fit. The catalog name often differs from the
    // one in config.xml, so the application id comes first.
    function nameFits(name, list) {
        var a = normName(name);
        if (!a || !list || !list.length) return true;
        return list.some(function (n) { n = normName(n); return !n || n.indexOf(a) >= 0 || a.indexOf(n) >= 0; });
    }
    function hasAppId(list) { return (list || []).some(function (id) { return appIds.hasOwnProperty(id); }); }
    function appIdOf(pkg) { for (var id in appIds) if (appIds.hasOwnProperty(id) && id.indexOf(pkg + '.') === 0) return id; return ''; }
    function goneEntry(r, pkg) {
        return { key: 'gone:' + (pkg || normName(r.name)), gone: true, pkg: pkg || '', name: r.name, category: knownCategory(r.category), reason: r.reason || '', note: r.note || '', since: r.since || '', appId: pkg ? appIdOf(pkg) : '' };
    }
    function byName(a, b) { return normName(a.name) < normName(b.name) ? -1 : normName(a.name) > normName(b.name) ? 1 : 0; }
    // Removed apps on this TV: an installed package with a removed id that no catalog app claims.
    function goneOnTv() {
        var out = [];
        Object.keys(installed).forEach(function (p) {
            var r = removedIds.hasOwnProperty(p) ? removedIds[p] : null;
            if (!r || !r.name || claimOf(p) || !(r.derived || hasAppId(r.appIds) || nameFits(r.name, tvNames[p]))) return;
            out.push(goneEntry(r, p));
        });
        return out.sort(byName);
    }
    // Every removed entry of the official catalog, one per name; the installed copy's when the TV has it.
    function goneAll() {
        var out = [], seen = {}, tv = goneOnTv();
        tv.forEach(function (g) { seen[normName(g.name)] = true; out.push(g); });
        ((officialCat && officialCat.providers) || []).forEach(function (p) {
            ((p.catalog && Array.isArray(p.catalog.removed)) ? p.catalog.removed : []).forEach(function (e) {
                if (!e || typeof e.name !== 'string' || !normName(e.name) || seen[normName(e.name)]) return;
                seen[normName(e.name)] = true;
                out.push(goneEntry({ name: e.name.trim(), category: typeof e.category === 'string' ? e.category : '', reason: typeof e.reason === 'string' ? e.reason : '', note: typeof e.note === 'string' ? e.note : '', since: /^\d{4}-\d{2}-\d{2}$/.test(e.since || '') ? e.since : '' }, ''));
            });
        });
        return out;
    }
    function goneByKey(k) { var l = goneAll(); for (var i = 0; i < l.length; i++) if (l[i].key === k) return l[i]; return null; }
    // Search: removed entries by name, only where the official catalog is in view.
    function goneMatches(q) {
        if (srcFilter !== 'all' && srcFilter !== 'official') return [];
        return goneAll().filter(function (g) { return normName(g.name).indexOf(q) >= 0; }).sort(byName);
    }
    function heldElsewhere(x, v) {
        var p = tvPkg(v);
        if (!p || !installed.hasOwnProperty(p)) return '';
        var from = sourceOfPkg(p);
        return from === x.source ? '' : from === 'official' ? tr('the official catalog') : sourceName(from, true) || tr('{0} (a source no longer on this TV)', from);
    }

    function visible(all) {
        return all.filter(function (x) {
            if (srcFilter !== 'all' && x.source !== srcFilter) return false;
            if (x.adult && !settings.showAdult) return false;
            if (x.needsHead && !settings.showNeedsHead) return false;
            if (plugHides(x.category)) return false;   // its plugin is turned off (#206)
            return true;
        });
    }

    // True when catalog version a is newer than installed version b, comparing the numbers in them
    // ("10.11.2" > "10.10.7", "2.1.1" > "2.0.9"); a downgrade or an unreadable version is no update.
    function newer(a, b) {
        if (!a || !b || a === b) return false;
        var x = String(a).match(/\d+/g) || [], y = String(b).match(/\d+/g) || [];
        for (var i = 0; i < Math.max(x.length, y.length); i++) {
            var p = parseInt(x[i] || '0', 10), q = parseInt(y[i] || '0', 10);
            if (p !== q) return p > q;
        }
        return false;
    }

    // Which catalog app an installed package belongs to. Several apps can ship the same package id
    // (every Jellyfin build is AprZAARz4r; TizenTube and the group of its forks are both xvvl3S1TT1),
    // and the TV has one of them. In this order:
    //   - the app TV-Store wrote down when it installed the package, unless the TV now has a
    //     version that app never had, or one that only another of the apps offers (a phone or PC
    //     put another app's copy over it; that record is then dropped);
    //   - the app whose file carries the installed version;
    //   - an app that is not behind the TV: a copy newer than everything an app offers is not that
    //     app's (Apps2Samsung#1252: a fork at 2.3.0 was read as the original, whose newest is 2.1.1,
    //     and so never saw the fork's update);
    //   - else the first in catalog order (the provider the heads list first).
    // Among equals the app that has the file TV-Store installed goes first.
    // With verbose logging on, each package that several apps ship goes into the TV-Store log with
    // the app it was given to and why: the service cannot see this, and a report about an update
    // from the wrong app (Apps2Samsung#1276) cannot be read without it. Sent when it changes.
    var claims = null, claimLog = '';
    function claimOf(pkg) {
        if (!claims) {
            claims = {};
            var learned = false, said = [];
            Object.keys(installed).forEach(function (p) {
                // Only the source the package came from claims it (#82): its updates come from there.
                var from = sourceOfPkg(p), have = installed[p], file = installedFile[p], cands = [];
                catalogApps.forEach(function (x) {
                    if (x.source !== from || renamedApp(x, p)) return;
                    var vs = x.variants.filter(function (v) { return v.packageId === p; });
                    if (vs.length) cands.push({ app: x, vs: vs });
                });
                if (!cands.length) return;
                function exact(c) { return c.vs.some(function (v) { return !!v.version && v.version === have; }); }
                function notBehind(c) { return c.vs.some(function (v) { return !newer(have, v.version) || (!!v.beta && !newer(have, v.beta.version)); }); }
                function candOf(k) { for (var i = 0; i < cands.length; i++) if (cands[i].app.key === k) return cands[i]; return null; }
                function best(list) {
                    for (var i = 0; i < list.length; i++) if (file && list[i].vs.some(function (v) { return v.file === file; })) return list[i];
                    return list[0];
                }
                // The Jellyfin apps all declare 0.1.0 (#124): the one TV-Store installed is the one it wrote down.
                var rec = installedWeb.hasOwnProperty(p) ? candOf(installedWeb[p].key) : null;
                var same = cands.filter(exact), near = cands.filter(notBehind), stale = '';
                if (!rec && installedApp.hasOwnProperty(p)) {
                    rec = candOf(installedApp[p]);
                    if (rec && !notBehind(rec)) rec = null;
                    // The TV has a version the app written down does not offer and another app does: a
                    // phone or PC put that other app's copy over it (the fork taken from here, then the
                    // original put back from a PC). The record is dropped, so the version decides again.
                    else if (rec && same.length && same.indexOf(rec) < 0) { stale = installedApp[p]; rec = null; delete installedApp[p]; learned = true; }
                }
                claims[p] = (rec || best(same.length ? same : near.length ? near : cands)).app.key;
                if (settings.verboseLog && cands.length > 1) said.push('claim: ' + p + ' v' + (have || '?') + ' on the TV -> ' + claims[p]
                    + ' (' + (rec ? 'the app TV-Store wrote down' : same.length ? 'its file has the version on the TV' : near.length ? 'not behind the TV' : 'first in catalog order') + ')'
                    + '; candidates ' + cands.map(function (c) { return c.app.key + ' ' + c.vs.map(function (v) { return v.file + ' v' + (v.version || '?'); }).join(' + '); }).join(', ')
                    + '; app written down: ' + (installedWeb.hasOwnProperty(p) ? installedWeb[p].key + ' (web version)' : stale ? stale + ' (dropped: the version on the TV is another app\'s)' : installedApp.hasOwnProperty(p) ? installedApp[p] + (rec ? '' : ' (not used: the TV is past it, or the catalog no longer has it)') : 'none')
                    + '; file written down: ' + (file || 'none') + '; source ' + (from || 'official'));
                // A copy TV-Store installed before it kept that record (0.3.57): written down now, while
                // the version still says which of the apps it is. Later both can be ahead of the TV, and
                // the file name is the same in both (Apps2Samsung#1276 had this with its own record).
                if (!installedApp.hasOwnProperty(p) && file && cands.length > 1 && same.length === 1 && same[0].vs.some(function (v) { return v.file === file; })) { installedApp[p] = same[0].app.key; learned = true; }
            });
            if (learned) saveApps();
            if (said.length && said.join('\n') !== claimLog) { claimLog = said.join('\n'); xhr('POST', '/log/page', { lines: said }, function () {}); }
        }
        return claims[pkg];
    }
    function setInstalled(map) { installed = map; claims = null; if (Object.keys(map).length) pruneWeb(map); }

    // Installed / update state of an app: from the variants whose package id the TV lists. Several
    // can match (#17); then the installed application id narrows it down where the builds differ in
    // it, the file TV-Store itself installed settles it, and failing that the one build the user
    // pinned (#29: an app installed from a phone leaves no file behind). Otherwise known is false:
    // the screens say the variant is not known instead of naming the first one, and no update starts
    // without the user picking the build (it could swap theirs for another).
    function state(x) {
        var hits = [];
        for (var i = 0; i < x.variants.length; i++) {
            var v = x.variants[i], p = tvPkg(v);
            if (p && installed.hasOwnProperty(p) && (p !== v.packageId || claimOf(p) === x.key)) hits.push(i);
        }
        if (!hits.length) return { installed: false };
        var byApp = hits.filter(function (i) { return x.variants[i].appId && appIds[tvAppId(x.variants[i])]; });
        if (byApp.length) hits = byApp;
        var pick = hits[0], known = hits.length === 1, byPin = false, file = installedFile[tvPkg(x.variants[pick])];
        for (var j = 0; j < hits.length; j++) if (x.variants[hits[j]].file === file) { pick = hits[j]; known = true; }
        if (!known) {
            var pinnedHits = hits.filter(function (i) { return isPinned(x, i); });
            if (pinnedHits.length === 1) { pick = pinnedHits[0]; known = true; byPin = true; }
        }
        var c = versions(x, x.variants[pick]);
        // Whose build it is, for a group that folds builds by several people (the TizenTube forks),
        // when the builds that can be on the TV are all by one of them.
        var owner = x.variants[pick].owner || '';
        if (!owner || !hits.every(function (i) { return x.variants[i].owner === owner; }) || x.variants.every(function (w) { return w.owner === owner; })) owner = '';
        return { installed: true, version: c.version, update: c.update, variant: pick, known: known, byPin: byPin, latest: c.latest, unknown: c.unknown, beta: !!c.beta, owner: owner };
    }
    // The version of build v on the TV against the catalog's: { version, latest, update, unknown }.
    // A build with a web_version (#124) is compared on that, with the one TV-Store wrote down when
    // it installed the app. Nothing written down (it came from a phone or PC, or from before this)
    // is `unknown`: no version to show and no update, since TV-Store's plain package would replace
    // a Jellyfin the desktop app built with the user's server, sign-in and plugins.
    function versions(x, v) {
        var pkg = tvPkg(v);
        if (v.webVersion) {
            var rec = webRecord(x, pkg), have = rec ? rec.web : '';
            return { version: have, latest: v.webVersion, update: newer(v.webVersion, have), unknown: !have };
        }
        // On the beta line the comparison is with the beta (#168). TV-Store itself is offered its
        // beta from the stable version too: that is what the switch is for on this screen.
        var b = betaOf(v);
        if (b && (onBeta(v, b, installed[pkg]) || (isSelf(x) && newer(b.version, installed[pkg])))) return { version: installed[pkg], latest: b.version, update: newer(b.version, installed[pkg]), unknown: false, beta: true };
        return { version: installed[pkg], latest: v.version, update: newer(v.version, installed[pkg]), unknown: false };
    }
    // How the version on the TV reads: "v12.4.0", or that it is not known.
    function haveText(st) { return st.unknown ? tr('version not known') : st.version ? 'v' + st.version : ''; }
    var WEB_UNKNOWN = 'TV-Store did not install this copy, so it cannot tell which version is on the TV and offers no update. Installing it from here once settles that; a copy built by Apps2Samsung on a PC with your server, sign-in or plugins would be replaced by the plain package.';

    // The state of one build of an app, for its pinned card (#29): installed when the TV has that
    // build's package and nothing says it is another build; `other` when the TV is known to have a
    // different build of the same package.
    function variantState(x, i) {
        var st = state(x), v = x.variants[i];
        if (!st.installed || x.variants[st.variant].packageId !== v.packageId) return { installed: false };
        if (st.known && st.variant !== i) return { installed: false, other: true };
        var c = versions(x, v);
        return { installed: true, version: c.version, update: c.update, latest: c.latest, exact: st.known, unknown: c.unknown, beta: !!c.beta };
    }

    // What the platform says about this very app: null off a TV.
    // Asked once: the call into the platform blocks the page for some 15 ms on a TV, and the picture
    // for the browser store page asks it for every app, every 3 s. The answer cannot change while
    // this page lives (an update of TV-Store starts it again).
    var selfKnown = false, selfIs = null;
    function selfInfo() {
        if (!selfKnown) {
            selfKnown = true;
            try { var i = tizen.application.getCurrentApplication().appInfo; selfIs = i ? { id: i.id, packageId: i.packageId, version: i.version } : null; } catch (e) { selfIs = null; }
        }
        return selfIs;
    }
    // TV-Store's own catalog entry: by its package id, or, when a head installed it under another id
    // (Apps2Samsung's "Install under a new package id" rewrites the package part only), by the
    // application part of the id, which the rename keeps, plus the entry's name.
    function self() {
        var info = selfInfo(), pkg = info ? info.packageId : '', app = info && info.id ? String(info.id).split('.').pop() : '', byName = null;
        for (var i = 0; i < catalogApps.length; i++)
            for (var j = 0; j < catalogApps[i].variants.length && catalogApps[i].source === 'official'; j++) {
                var v = catalogApps[i].variants[j];
                if (pkg && v.packageId === pkg) return catalogApps[i];
                if (app && v.appId && String(v.appId).split('.').pop() === app && /TV-Store/i.test(catalogApps[i].name)) byName = byName || catalogApps[i];
            }
        return byName;
    }
    // This copy runs under a package id that is not its catalog one: a head renamed it at install.
    // It cannot update itself then (an install from here would land a second TV-Store under the
    // catalog id); the head that renamed it remembers the id and updates the right tile.
    function selfRenamed() {
        var me = self(), info = selfInfo();
        return !!(me && info && info.packageId && !me.variants.some(function (v) { return v.packageId === info.packageId; }));
    }
    // TV-Store's own entry in the catalog. It updates itself (#41): the installer stops the service
    // that sent the install, and the install lands all the same.
    function isSelf(x) { return !!x && x === self(); }
    var SELF_HOW = 'This copy of TV-Store was installed under another package id by Apps2Samsung, so it is updated from there: Apps2Samsung on a phone or PC (On the TV, Update).';
    // With "Update TV-Store automatically" on (#154; before it the #41 switch "Let TV-Store update
    // itself", still honoured where it was on), the service installs TV-Store's own package
    // through sdbd and expects to be stopped by the installer on the way (Apps2Samsung#1005 saw
    // the install land anyway). Not for a copy a head installed under another package id: an
    // install from here would land a second TV-Store. Never part of Update all, which it would end.
    // Update on TV-Store's own page and row installs it too, with or without the switch: it is a
    // press on Update, and the question in the middle of the screen did the same already. The
    // switch (selfSwitch) is about updates that start by themselves.
    function selfCan(x) { return isSelf(x) && !selfRenamed(); }
    function selfSwitch() { return !!(settings.selfUpdate || settings.autoUpdateSelf); }
    var SELF_AUTO = 'TV-Store is updating itself, because \u201cUpdate TV-Store automatically\u201d is on in Settings. It closes during the install; open it again after a minute and it says whether the update landed.';
    var SELF_TRY = 'TV-Store installs its own update. It closes during the install; open it again after a minute and it says whether the update landed.';
    // A self-update that did not land, from the marker the service found at start: { mark, outcome }.
    // One that landed is said in a toast and nothing more (boot): as a notice with a Got it, it
    // stood there until someone pressed it, and next to "TV-Store v... is out" when the next
    // version came before that (#126).
    var selfResult = null;
    function selfOutcome(mark) { return mark && mark.to && mark.to === VERSION ? 'landed' : mark && mark.from && mark.from === VERSION ? 'not-landed' : 'unknown'; }
    // What there is to say about TV-Store's own version, when the catalog has a newer one:
    // { app, vIdx, latest, own, here, renamed }. here: this TV can install it from this screen.
    // A copy a head installed under another package id is listed by the platform under that id, so
    // state() cannot see it: the catalog's version is held against our own, and the update is the
    // head's to do (an install from here would land a second TV-Store).
    function selfNews() {
        var me = self(), ms = me ? state(me) : null;
        if (ms && ms.update) {
            var v = me.variants[ms.variant];
            return { app: me, vIdx: ms.variant, latest: ms.latest, own: ms.version, renamed: false, beta: !!ms.beta,
                     here: !!(ms.known && v && !v.needsHead && fits(v) && !selfRenamed() && armed() && !signPlan(v).missing && !settingsBlock(me, v, ms)) };
        }
        if (me && selfRenamed()) {
            var own = (selfInfo() || {}).version || '', latest = me.variants[0] ? me.variants[0].version : '';
            if (own && latest && newer(latest, own)) return { app: me, vIdx: 0, latest: latest, own: own, here: false, renamed: true };
        }
        return null;
    }
    // It is said in the middle of the screen, once per start, with one answer (#126). It stood where
    // the greeting stands, as a notice with a Got it: one for an update that did not land and one
    // for the version that is out, to be answered one after the other. Later holds for that version
    // (hideSelfNotice, #43); the On the TV row and the app's page keep saying it. Not while "Update
    // TV-Store automatically" is about to do it by itself.
    var popup = null, popReturn = null, selfAsked = '';
    function selfAsk() {
        if (popup || sheet || loading || problem || !armed() || view !== 'install' || (job && job.running)) return;
        var news = selfNews();
        if (selfResult) popup = { kind: 'failed', mark: selfResult.mark, news: news };
        else if (news && settings.hideSelfNotice !== news.latest && selfAsked !== news.latest
                 && !(settings.autoUpdateSelf && news.here && selfCan(news.app) && !autoWaits(news.app, state(news.app)))) popup = { kind: 'out', news: news };
        else return;
        if (news) selfAsked = news.latest;
        popReturn = document.activeElement && document.activeElement.getAttribute ? document.activeElement.getAttribute('data-k') : null;
        var n = popup.news, m = popup.mark, last = m && m.lines && m.lines.length ? m.lines[m.lines.length - 1].replace(/^\S+\s+/, '') : '';
        popEl.innerHTML = popup.kind === 'failed'
            ? popHtml(true, tr('The update to v{0} did not land', m.to || '?'), tr(last
                ? 'This is still v{0}. Last log line before TV-Store closed: {1}. Update it from Apps2Samsung on a phone or PC (On the TV, Update).'
                : 'This is still v{0}. Update it from Apps2Samsung on a phone or PC (On the TV, Update).', VERSION, last), [['selflater', 'OK']])
            : n.here ? popHtml(false, tr(n.beta ? 'TV-Store v{0} (beta) is out' : 'TV-Store v{0} is out', n.latest), tr('This TV has v{0}. TV-Store closes while it updates; open it again after a minute.', n.own), [['selfnow', tr('Update now')], ['selflater', tr('Later')]])
            : popHtml(false, tr('TV-Store v{0} is out', n.latest), tr(n.renamed
                ? 'This TV has v{0}. This copy was installed under another package id by Apps2Samsung. Update it from Apps2Samsung on a phone or PC (On the TV, Update).'
                : 'This TV has v{0}. Update it from Apps2Samsung on a phone or PC (On the TV, Update).', n.own), [['selflater', 'OK']]);
        popEl.className = 'pop on';
        var first = popEl.querySelector('.btn.f');
        if (first) focusOnly(first);
    }
    function popHtml(bad, title, text, btns) {
        return '<div class="popbox' + (bad ? ' bad' : '') + '"><div class="eyebrow">TV-Store</div><h2>' + esc(title) + '</h2><p>' + esc(text) + '</p><div class="popbtns">'
            + btns.map(function (b, i) { return '<button class="btn' + (i === 0 ? ' primary' : '') + ' f" data-k="' + b[0] + '" data-act="' + b[0] + '">' + esc(b[1]) + '</button>'; }).join('') + '</div></div>';
    }
    function closePop() { popup = null; popEl.className = 'pop'; popEl.innerHTML = ''; }
    // OK, Later and RETURN: an update that did not land is put away, and the version it was about
    // is not asked about again.
    function answerPop() {
        var p = popup;
        if (!p) return;
        if (p.kind === 'failed') { selfResult = null; xhr('POST', '/selfupdate/ack', { version: VERSION }, function () {}); }
        if (p.news) { settings.hideSelfNotice = p.news.latest; saveSettings(); }
        closePop();
        focusKey(popReturn) || focusFirst();
    }
    function updates() { return catalogApps.filter(function (x) { return state(x).update; }); }
    function onTv() { return catalogApps.filter(function (x) { return state(x).installed; }); }
    function byKey(k) { for (var i = 0; i < catalogApps.length; i++) if (catalogApps[i].key === k) return catalogApps[i]; return null; }
    // Armed: this TV can install. Certificates handed over by Apps2Samsung, or an installer on this
    // TV that is turned on and signs with its own (#215).
    function armed() { return !!(ready && (ready.certReady || iplugSigns())); }
    // The installer on this TV as the service found it (/ping's installerPlugin), null when there is none.
    function iplug() { var i = ready && ready.installerPlugin; return i && i.present && i.id && i.name ? i : null; }
    function iplugOn() { var i = iplug(); return !!(i && i.on); }
    function iplugSigns() { return iplugOn() && iplug().signs === true; }
    function iplugAsks() { return iplugOn() && iplug().prompts === true; }
    // An Android app (.apk, 0.3.81) installs only through an installer that takes one.
    function iplugApk() { return iplugOn() && (iplug().types || []).indexOf('apk') >= 0; }

    // ---- small builders ---------------------------------------------------------------------------
    function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
    function catName(id) { return tr(CATEGORY_NAMES[knownCategory(id)]); }
    function knownCategory(id) { return typeof id === 'string' && CATEGORY_NAMES.hasOwnProperty(id) ? id : 'other'; }
    function hashOf(text) { var h = 0; for (var i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) >>> 0; return h; }
    // Takes the categories from the community catalog: { id: name } in display order, and
    // { id: "#RRGGBB" }. Ids and colours that do not look right are skipped, "other" is always
    // there (last, unless the catalog places it), and a catalog without categories keeps the
    // built-in ones. A category without a colour gets one from the palette by its id.
    function applyCategories(catalog) {
        var names = catalog && catalog.categories, colors = (catalog && catalog.category_colors) || {}, order = [], map = {};
        if (names && typeof names === 'object') for (var id in names) {
            if (!names.hasOwnProperty(id) || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id) || map.hasOwnProperty(id)) continue;
            var n = typeof names[id] === 'string' ? names[id].trim() : '';
            if (!n) continue;
            order.push(id); map[id] = n.slice(0, 60);
        }
        if (!order.length) return;
        if (!map.hasOwnProperty('other')) { order.push('other'); map.other = 'Other'; }
        var col = {};
        order.forEach(function (c) {
            var v = colors.hasOwnProperty(c) && typeof colors[c] === 'string' ? colors[c].trim() : '';
            col[c] = /^#[0-9A-Fa-f]{6}$/.test(v) ? v : CATEGORY_COLORS[c] || PALETTE[hashOf(c) % PALETTE.length];
        });
        CATEGORY_ORDER = order; CATEGORY_NAMES = map; CATEGORY_COLORS = col;
    }
    // The app's tile: its icon from the service when the catalog names one (#66), the first letter
    // on the category colour until it is there, or for good when the service has none to show.
    // The letter stays underneath: the icon only covers it once it has loaded, and a failed load
    // takes the image out again.
    function tile(x, size, icon) {
        // Its category's colour; an app under "other" gets one from the palette by its name, so the
        // same app always looks the same.
        var m = String(x.name || '').match(/[A-Za-z0-9]/), c = knownCategory(x.category);
        var bg = c !== 'other' ? CATEGORY_COLORS[c] : x.name ? PALETTE[hashOf(String(x.name)) % PALETTE.length] : CATEGORY_COLORS.other;
        // An app the catalog has no icon for shows the one it has on the TV, once it is installed
        // (#126): the apps that are not in the catalog, and a repository's that names no icon.
        icon = icon || x.icon;
        var src = icon ? BASE + '/icon/' + icon : tvIconOf(x);
        // decoding="sync" (#126): a browser that decodes large images off the frame (Chromium 65 and up)
        // first paints the tile without its icon and adds it a frame later, again every time the focus
        // scales a card or the Selected card is rebuilt: the icon blinked between the bare rounded tile
        // and its own shape. An older browser ignores the attribute and decodes in the frame anyway.
        var img = src ? '<img class="ic" alt="" decoding="sync" src="' + esc(src) + '" onload="this.parentNode.classList.add(\'has\')" onerror="if(this.parentNode)this.parentNode.removeChild(this)">' : '';
        return '<div class="tile s' + size + '" style="background:' + bg + '">' + img + '<span class="lt">' + esc(m ? m[0].toUpperCase() : '?') + '</span></div>';
    }
    // The icon the TV itself has for the app: by the application id of any of its builds.
    function tvIconOf(x) {
        var ids = x.other ? [x.id] : x.gone ? [x.appId] : (x.variants || []).map(tvAppId);
        for (var i = 0; i < ids.length; i++) if (ids[i] && tvIcons.hasOwnProperty(ids[i])) return thumbOf(tvIcons[ids[i]]);
        return '';
    }
    // A small copy of each of the TV's own icons (#126). An app's icon on the TV is as large as its
    // developer made it, and the list under On the TV shows dozens of them at 66 px: the TV decoded
    // and scaled every one of them again while the list moved, and moving through the apps that are
    // not in the catalog stuttered. Each icon is drawn once on a canvas of at most THUMB px and kept
    // as a blob: address; the page shows that copy from then on. One at a time, and only while the
    // remote rests, so making them holds nothing up. Where the browser cannot do this (no toBlob
    // before Tizen 4, or a canvas it will not let the page read back) the icon shows as it is.
    var THUMB = 192;
    var tvThumbs = {};         // file: address -> blob: address of its small copy, or '' when it shows as it is
    var thumbQueue = [], thumbBusy = false, thumbNow = '', thumbAgain = false;   // thumbNow: the one being made; thumbAgain: its icon changed meanwhile
    var thumbsWork = (function () {
        try { var c = document.createElement('canvas'); return typeof Image === 'function' && !!c.getContext && typeof c.toBlob === 'function' && !!window.URL && typeof window.URL.createObjectURL === 'function'; }
        catch (e) { return false; }
    })();
    function thumbOf(file) {
        if (!thumbsWork) return file;
        if (tvThumbs.hasOwnProperty(file)) return tvThumbs[file] || file;
        if (file === thumbNow) return file;
        // Asked for by a page: before the ones nothing shows yet.
        var at = thumbQueue.indexOf(file);
        if (at > 0) thumbQueue.splice(at, 1);
        if (at !== 0) thumbQueue.unshift(file);
        return file;
    }
    function queueThumbs() {
        if (!thumbsWork) return;
        for (var id in tvIcons) if (tvIcons.hasOwnProperty(id) && !tvThumbs.hasOwnProperty(tvIcons[id]) && tvIcons[id] !== thumbNow && thumbQueue.indexOf(tvIcons[id]) < 0) thumbQueue.push(tvIcons[id]);
    }
    // An app that was installed again may have a new icon at the same place.
    function dropThumb(file) {
        if (!file) return;
        delete iconSeen[file];   // the image that kept the old icon loaded
        if (file === thumbNow) thumbAgain = true;
        if (!tvThumbs.hasOwnProperty(file)) return;
        if (tvThumbs[file]) { delete iconSeen[tvThumbs[file]]; try { window.URL.revokeObjectURL(tvThumbs[file]); } catch (e) {} }
        delete tvThumbs[file];
    }
    function nextThumb() {
        if (thumbBusy || !thumbQueue.length || Date.now() - lastKey < 1500 || (job && job.running)) return;
        var file = thumbQueue.shift(), img = new Image();
        function done(address) {
            thumbBusy = false; thumbNow = '';
            if (thumbAgain) {   // made from the icon as it was: once more, from the new one
                thumbAgain = false;
                if (address) { delete iconSeen[address]; try { window.URL.revokeObjectURL(address); } catch (e) {} }
                thumbQueue.unshift(file); return;
            }
            tvThumbs[file] = address || '';
            // The large original need not stay loaded once its small copy is there.
            if (address) delete iconSeen[file];
        }
        thumbBusy = true; thumbNow = file;
        img.onerror = function () { done(''); };
        img.onload = function () {
            try {
                var w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, THUMB / Math.max(w, h));
                if (!(w > 0) || !(h > 0) || k === 1) return done('');
                var c = document.createElement('canvas');
                c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
                c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
                c.toBlob(function (blob) {
                    if (!blob) return done('');
                    // Loaded once here, so the page shows it from its first frame (see iconSeen).
                    var address = window.URL.createObjectURL(blob), keep = new Image();
                    keep.onload = function () { iconSeen[address] = keep; done(address); };
                    keep.onerror = function () { done(''); };
                    keep.src = address;
                });
            } catch (e) { done(''); }
        };
        img.src = file;
    }
    // An icon that loaded once is shown from the first frame wherever it comes back (#126). A tile
    // starts as its letter and turns into its icon when the image has loaded, which is a frame or
    // more after the page is built: every time a page was built again (a search, a category, Show
    // all, On the TV, and back) all icons blinked from letter to icon. The images that loaded are
    // remembered by address, and a tile that is added to the page with one of those is marked
    // before the browser draws it.
    // Each of them is also held on to, as an image of its own that is in no page: after a couple of
    // minutes on another page the browser had let the icons go, and going back drew every tile empty
    // first and its icon a moment later. An image that something still holds stays loaded.
    var iconSeen = {};         // address -> the image that keeps it loaded
    document.addEventListener('load', function (e) {
        var t = e.target, src = t && t.className === 'ic' && t.getAttribute ? t.getAttribute('src') : '';
        if (!src || iconSeen.hasOwnProperty(src)) return;
        var keep = true;
        if (typeof Image === 'function') { keep = new Image(); keep.src = src; }
        iconSeen[src] = keep;
    }, true);
    if (typeof MutationObserver === 'function') new MutationObserver(function (recs) {
        recs.forEach(function (r) {
            Array.prototype.forEach.call(r.addedNodes, function (n) {
                if (n.nodeType !== 1) return;
                Array.prototype.forEach.call(n.querySelectorAll('img.ic'), function (img) {
                    if (iconSeen.hasOwnProperty(img.getAttribute('src')) && img.parentNode) img.parentNode.classList.add('has');
                });
            });
        });
    }).observe(appEl, { childList: true, subtree: true });
    function badge(cls, text) { return '<span class="badge ' + cls + '">' + esc(text) + '</span>'; }
    // Pricing (#176): the catalog's flags say paid (stops working, or loses its main features, without
    // payment) or freemium (the main job stays free). Neither is a free app, which gets no badge. An
    // app with several files is paid when one of them is; a file's own row shows that file's.
    function priceOf(flags) { flags = Array.isArray(flags) ? flags : []; return flags.indexOf('paid') >= 0 ? 'paid' : flags.indexOf('freemium') >= 0 ? 'freemium' : ''; }
    function priceBadge(p) { return p === 'paid' ? badge('b-warn', tr("Paid")) : p === 'freemium' ? badge('b-mute', tr("Freemium")) : ''; }
    function subline(x) { return x.variants.length > 1 ? tr('{0} variants', x.variants.length) : (verOf(x.variants[0]) ? 'v' + verOf(x.variants[0]) : x.variants[0].file); }
    function cardBadges(x) {
        var st = state(x), b = srcBadge(x);
        if (st.installed) b += st.update ? badge('b-warn', tr("Update")) : badge('b-ok', tr("Installed"));
        else if (isNew(x)) b += badge('b-new', tr("New"));
        var bv = x.variants.map(betaOf).filter(Boolean)[0];
        if (bv) b += badge('b-beta', tr('Beta {0}', bv.version));
        if (tooNew(x)) b += badge('b-warn', tr("Needs Tizen {0}", lowestTizen(x)));
        if (x.adult) b += badge('b-warn', '18+');
        if (x.root) b += badge('b-warn', 'root');
        b += priceBadge(x.price);
        if (x.partner) b += badge('b-mute', tr("Partner certificate"));
        if (x.needsHead) b += badge('b-mute', tr("Phone or PC"));
        return b;
    }
    function pinBadges(x, i) {
        var vs = variantState(x, i), v = x.variants[i], b = srcBadge(x);
        if (vs.installed) b += vs.update ? badge('b-warn', tr("Update to v{0}", vs.latest)) : badge('b-ok', haveText(vs) ? tr('Installed · {0}', haveText(vs)) : tr("Installed"));
        else if (vs.other) b += badge('b-mute', tr("Other build on the TV"));
        else if (verOf(v)) b += badge('b-mute', 'v' + verOf(v));
        if (vs.installed && vs.unknown) b += badge('b-mute', tr('v{0} in the catalog', vs.latest));
        if (!fits(v)) b += badge('b-warn', tr("Needs Tizen {0}", v.tizen));
        if (x.adult) b += badge('b-warn', '18+');
        if (x.root) b += badge('b-warn', 'root');
        b += priceBadge(v.price);
        if (v.certLevel === 'partner') b += badge('b-mute', tr("Partner"));
        if (v.needsHead) b += badge('b-mute', tr("Phone or PC"));
        return b;
    }
    var CHECK = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#0D1B2A" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5 9-10"/></svg>';
    var CROSS = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#0D1B2A" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    var CHEV = '<svg viewBox="0 0 8 14" width="10" height="18" fill="none" stroke="#9FB0C6" stroke-width="1.6" style="margin-left:14px;flex:none"><path d="M1 1l6 6-6 6"/></svg>';

    // ---- header and footer --------------------------------------------------------------------------
    function renderHeader() {
        $('tabInstall').className = 'pillbtn f' + (view === 'install' ? ' on' : '');
        $('tabTv').className = 'pillbtn f' + (view === 'tv' ? ' on' : '');
        var n = updates().length, c = $('updCount');
        c.style.display = n ? '' : 'none'; c.textContent = n;
        var st = $('state'), t = $('stateText');
        if (problem) { st.className = 'state bad'; t.textContent = problem.short || tr("Not working"); }
        else if (loading) { st.className = 'state mute'; t.textContent = tr("Starting"); }
        else if (job && job.running) { st.className = 'state ok'; t.textContent = tr("Installing {0}", job.app.name); }
        else if (!armed()) { st.className = 'state warn'; t.textContent = tr("Waiting to be armed"); }
        else { st.className = 'state ok'; t.textContent = tr("Ready"); }
    }
    function renderFoot() {
        var bits = [];
        if (device) bits.push(device);
        if (ready && ready.ownIp) bits.push(ready.ownIp);
        bits.push('TV-Store v' + VERSION);
        $('dev').textContent = bits.join(' · ');
        fitFoot();
    }

    // ---- the store page (C1, C5) ------------------------------------------------------------------
    function greeting() { var h = new Date().getHours(); return tr(h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening'); }

    function selCard(x) {
        if (!x) return '<div class="selcard" id="selcard"><div class="selbody"><div class="eyebrow">' + tt("Selected") + '</div><div class="selname">' + tt("Pick an app") + '</div></div></div>';
        var st = state(x), b = srcBadge(x);
        if (st.installed) b += st.update ? badge('b-warn', tr("Update to v{0}", st.latest)) : badge('b-ok', haveText(st) ? tr('Installed · {0}', haveText(st)) : tr("Installed"));
        if (st.installed && st.unknown) b += badge('b-mute', tr('v{0} in the catalog', st.latest));
        if (!st.installed && isNew(x)) b += badge('b-new', tr("New"));
        if (x.variants.length > 1) b += badge('b-mute', tr('{0} variants', x.variants.length));
        else if (verOf(x.variants[0]) && !st.installed) b += badge('b-mute', 'v' + verOf(x.variants[0]));
        // Every badge of the card under the focus is here too (#231): on the card they share one
        // row and end in an ellipsis when a language makes them long, here they have the room.
        var bv = x.variants.map(betaOf).filter(Boolean)[0];
        if (bv) b += badge('b-beta', tr('Beta {0}', bv.version));
        if (tooNew(x)) b += badge('b-warn', tr("Needs Tizen {0}", lowestTizen(x)));
        if (x.adult) b += badge('b-warn', '18+');
        if (x.root) b += badge('b-warn', 'root');
        b += priceBadge(x.price);
        if (x.partner) b += badge('b-mute', tr("Partner certificate"));
        if (x.needsHead) b += badge('b-mute', tr("Phone or PC"));
        return '<div class="selcard" id="selcard">' + tile(x, 110)
            + '<div class="selbody"><div class="eyebrow">' + tt("Selected") + '</div><div class="selname">' + esc(x.name) + '</div>'
            + '<div class="seldesc">' + esc(x.description || catName(x.category)) + '</div><div class="badges">' + b + '</div></div>'
            + '<div class="selok">' + tt("Press OK") + '<svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="#2DD4BF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9 12l2 2 4-4"/></svg></div></div>';
    }

    // The strip for a card of the Hubs row (Vetro, a plugin's space). A hub is not an app, so the
    // strip kept the app it showed last: with the focus on a hub it described another card, and at
    // the start, where the Hubs row comes first, the first app of the row after it.
    function hubNow() {
        var list = [];
        if (vetroOnTv()) list.push('vetro');
        plugsOn().forEach(function (e) { if (plugApps(e).length) list.push(e.id); });
        return list;
    }
    function hubSel(id) {
        var e = id === 'vetro' ? null : plugsOn().filter(function (x) { return x.id === id; })[0];
        if (id !== 'vetro' && !e) return selCard(hover);
        var mark, name, desc, b = '';
        if (e) {
            var d = e.plugin, n = plugApps(e).length, c = d.colors || {};
            mark = '<div class="tile s110" style="background:' + esc(c.markGround || '#22304A') + ';color:' + esc(c.accent || '#F4F7FB') + ';font-weight:700' + (d.mark.length > 2 ? ';font-size:40px' : '') + '">' + esc(d.mark) + '</div>';
            name = d.name; desc = d.description || d.tagline || '';
            if (d.badge) b += badge('b-mute', d.badge);
            if (e.from === 'user') b += badge('b-warn', tr('Added by you'));
            b += badge('b-mute', tr(n === 1 ? '{0} app' : '{0} apps', n));
        } else {
            mark = '<div class="tile s110" style="background:#7C3AED"><span class="lt">V</span></div>';
            name = 'Vetro'; desc = tr('A manager for a rooted TV. OK opens Vetro; its own \u201cGet apps\u201d opens TV-Store again.');
            b = badge('b-root', tr('Needs root'));
        }
        return '<div class="selcard hub" id="selcard">' + mark
            + '<div class="selbody"><div class="eyebrow">' + tt("Selected") + '</div><div class="selname">' + esc(name) + '</div>'
            + '<div class="seldesc">' + esc(desc) + '</div><div class="badges">' + b + '</div></div>'
            + '<div class="selok">' + tt("Press OK") + '<svg viewBox="0 0 24 24" width="36" height="36" fill="none" stroke="#2DD4BF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9 12l2 2 4-4"/></svg></div></div>';
    }

    // From (#82): one chip per source, when the TV has more than the official catalog.
    function srcChips() {
        if (!sourcesOn()) return '';
        var list = [['all', tr('All sources')], ['official', tr('Official')]];
        sources.forEach(function (s) { if (s.manifest && s.enabled !== false) list.push([s.repositoryId, s.name || s.repositoryId]); });
        return '<div class="chips srcchips"><span class="clabel">' + tt("From") + '</span>' + list.map(function (o) {
            return '<span class="chip f' + (srcFilter === o[0] ? ' on' : '') + '" tabindex="0" data-k="src:' + esc(o[0]) + '" data-src="' + esc(o[0]) + '">' + esc(o[1]) + '</span>';
        }).join('') + '</div>';
    }
    function card(x, where) {
        return '<div class="card f' + (x.needsHead || tooNew(x) ? ' dim' : '') + '" tabindex="0" data-k="card:' + where + ':' + esc(x.key) + '" data-app="' + esc(x.key) + '">'
            // The name and one line: what the app is stands in the Selected strip, for the card under
            // the focus. With "Descriptions on the cards" on, the card says it too, in two lines.
            + tile(x, 68) + '<div class="nm">' + esc(x.name) + '</div><div class="mt">' + esc(settings.cardDesc ? (x.description || subline(x)) : subline(x)) + '</div><div class="badges">' + cardBadges(x) + '</div></div>';
    }
    // A pinned build's card (#29): the build's own label and state, and OK opens the sheet on it.
    function pinCard(x, i) {
        var v = x.variants[i];
        return '<div class="card f' + (v.needsHead || !fits(v) ? ' dim' : '') + '" tabindex="0" data-k="card:pinned:' + esc(x.key) + ':' + i + '" data-app="' + esc(x.key) + '" data-vi="' + i + '">'
            + tile(x, 68, v.icon) + '<div class="nm">' + esc(x.name) + '</div><div class="mt">' + esc(x.variants.length > 1 ? v.label : (verOf(v) ? 'v' + verOf(v) : v.file)) + '</div><div class="badges">' + pinBadges(x, i) + '</div></div>';
    }

    function shead(title, n) { return '<div class="shead"><span class="t">' + esc(title) + '</span><span class="n">' + n + '</span></div>'; }
    // A row of cards with its heading, or (grid) every card of one list in lines of six. The grid's
    // heading stands above the list, not in it (shead() where the page is built): the list then
    // holds lines of cards only and moves by whole lines (#126).
    function section(id, title, list, grid, more) {
        return '<div class="sect' + (grid ? ' grid lines' : '') + '">' + (grid ? '' : '<div class="shead"><span class="t">' + esc(title) + '</span><span class="n">' + list.length + '</span>'
            + (more ? '<span class="link f" tabindex="0" data-k="more:' + id + '" data-chip="' + id + '">' + tt("Show all ›") + '</span>' : '') + '</div>')
            + '<div class="strip" data-row="' + id + '"><div class="cards">' + list.map(function (x) { return card(x, id); }).join('') + '</div></div></div>';
    }

    // The Selected card takes this place in the page as it is built: what the rest of the page is
    // built from stays the same while the focus moves from app to app.
    var SEL = '<!--selected-->';
    function showSel(html) {
        if (html === selHtml && $('selcard')) return;
        var sc = $('selcard');
        if (sc) { sc.outerHTML = html; selHtml = html; }
    }
    // Where the rows stand, to put them back after the page is built again: an install that ends
    // changes a badge, and the row under the focus should not jump back to its first card for that.
    // Only into the list they were taken from: rowsMode is the category and the search the page on
    // screen was built for. Read from chip and query, which have changed by the time the page is
    // built again, it always matched, and Show all from a row further down opened the category
    // moved up by as much, through its first line of cards.
    var rowsMode = '';
    var chipFrom = null;       // { key, at }: what opened one category from the rows, and where the rows stood
    function rowsPlace() {
        var rows = $('rows'), at = { mode: rowsMode, top: 0, strips: {} };
        if (!rows) return null;
        at.top = rows.scrollTop;
        Array.prototype.forEach.call(rows.querySelectorAll('.strip'), function (s) { var id = s.getAttribute('data-row'); if (id && s.scrollLeft) at.strips[id] = s.scrollLeft; });
        return at;
    }
    function putRowsBack(at) {
        var rows = $('rows');
        if (!rows || !at || at.mode !== chip + '|' + query) return;
        Array.prototype.forEach.call(rows.querySelectorAll('.strip'), function (s) { var id = s.getAttribute('data-row'); if (id && at.strips[id]) s.scrollLeft = at.strips[id]; });
        if (lineStops.length) {
            var first = 0, near = 1e9;
            lineStops.forEach(function (l, n) { var d = Math.abs(l.start - at.top); if (d < near) { near = d; first = n; } });
            showLines(rows, first);
            return;
        }
        rows.scrollTop = at.top;
    }
    // The rows of cards show as whole rows (#126): the list is as high as the rows that fit, plus the
    // heading of the next one when there is room for all of it. Left to the room there happened to be,
    // the list ended anywhere: through the next row's heading on a TV with the "From" chips, which
    // take a line of their own.
    // The cards of one category or of a search stand in lines of six, and the list is as high as the
    // lines that fit: it showed two lines and the top half of a third.
    // A search can have a second list under its results, "No longer in the catalog", with a heading
    // of its own. Its lines do not stand a whole number of lines under the first one, so each line
    // is measured where it stands: a list as high as two lines of results showed the last results
    // and three quarters of the removed apps under them (#126).
    // The heading above the list, which stays where it is while the list moves.
    function listHead() {
        for (var n = pageEl.firstElementChild; n; n = n.nextElementSibling) if (n.classList.contains('shead')) return n;
        return null;
    }
    function lineStopsOf(rows, pad) {
        var base = rows.scrollTop - rows.getBoundingClientRect().top - pad, out = [], above = listHead();
        Array.prototype.forEach.call(rows.querySelectorAll('.sect.lines'), function (sect) {
            var strip = sect.querySelector('.strip'), head = sect.querySelector('.shead'), cur = null;
            if (!strip) return;
            var st = strip.getBoundingClientRect().top + base;
            Array.prototype.forEach.call(strip.querySelectorAll('.card'), function (c) {
                var top = Math.round(st + c.offsetTop);
                if (!cur || top !== cur.top) {
                    // start: where the list stands to show this line first, and head: the heading
                    // of the list it is in. The heading above the list says it then (showLines());
                    // with no heading there, the first line of a list brings its own along.
                    cur = { top: top, start: !cur && head && !above ? Math.round(head.getBoundingClientRect().top + base) : top, bottom: top + c.offsetHeight, head: head, cards: [] };
                    out.push(cur);
                }
                cur.cards.push(c);
            });
        });
        return out;
    }
    // Show the list from this line on, as high as the whole lines that fit from there. The heading
    // above the list is the one of the list its first line is in.
    function showLines(rows, first) {
        var pad = parseFloat(window.getComputedStyle(rows).paddingTop) || 0, s = lineStops[first], last = first, above = listHead();
        while (last + 1 < lineStops.length && lineStops[last + 1].bottom - s.start + LINE_ROOM <= linesRoom) last++;
        lineFirst = first;
        if (above) {
            if (linesHead === null) linesHead = above.innerHTML;
            var say = s.head ? s.head.innerHTML : linesHead;
            if (above.innerHTML !== say) above.innerHTML = say;
            // The list's own heading then stands right above its first line, at the list's edge,
            // where its lower edge would show: it is said above already.
            lineStops.forEach(function (l) { if (l.head) l.head.style.visibility = l.head === s.head ? 'hidden' : ''; });
        }
        rows.style.maxHeight = Math.round(pad + lineStops[last].bottom - s.start + LINE_ROOM) + 'px';
        if (rows.scrollTop !== s.start) rows.scrollTop = s.start;
    }
    function fitRows() {
        var rows = $('rows');
        rowsFit = 0; lineStops = []; linesRoom = 0; lineFirst = 0; linesHead = null;
        if (!rows) return;
        rows.style.maxHeight = '';
        var sects = rows.querySelectorAll('.sect');
        if (!sects.length) return;
        var pad = parseFloat(window.getComputedStyle(rows).paddingTop) || 0, room = rows.clientHeight - pad;
        if (sects.length && sects[0].classList.contains('lines')) {
            if (!(room > 0)) return;
            lineStops = lineStopsOf(rows, pad); linesRoom = room;
            if (lineStops.length) showLines(rows, 0);
            return;
        }
        if (sects.length < 2 || sects[0].classList.contains('grid')) return;
        var pitch = sects[1].offsetTop - sects[0].offsetTop;
        if (!(pitch > 0) || !(room > 0)) return;
        var gap = pitch - sects[0].offsetHeight, head = sects[0].querySelector('.shead'), headH = head ? head.offsetHeight : 0;
        var n = Math.max(1, Math.floor((room + gap / 2) / pitch)), left = room - n * pitch;
        rowsFit = n;
        rows.style.maxHeight = Math.round(pad + n * pitch + (headH && left >= headH + 6 ? headH + 4 : -gap / 2)) + 'px';
    }

    function renderStore() {
        var h = '', was = storeHtml, sel = '';
        storeHtml = null;
        if (problem) {
            h += '<div class="welcome"><div class="wmain"><h1>' + esc(problem.title) + '</h1><p>' + esc(problem.text) + '</p>'
                + (tried.length ? '<div class="hint mono" style="margin-top:18px">' + tried.map(esc).join('<br>') + '</div>' : '')
                + logBlock()
                + '<div class="btns" style="margin-top:26px"><button class="btn primary f" data-k="retry" data-act="retry">' + tt("Try again") + '</button></div></div></div>';
            pageEl.innerHTML = h; return;
        }
        if (loading) {
            pageEl.innerHTML = '<div class="welcome"><div class="wmain"><h1>' + esc(greeting()) + '</h1><p>' + tt("Loading the catalog…") + '</p><div class="waiting"><span class="spin"></span>' + tt("Fetching the signed catalog and checking its signature.") + '</div></div></div>';
            return;
        }
        if (!armed()) {
            var ip = ready && ready.ownIp ? ready.ownIp : tr('this TV’s address');
            h += '<div class="welcome"><div class="wmain"><h1>' + tt("Welcome. One thing to do first.") + '</h1>'
                + '<p>' + tt('TV-Store signs every app it installs with your own certificate, the same one Apps2Samsung uses. Hand it over once from your phone or PC and this TV installs on its own from then on.') + '</p>'
                + '<div class="steps"><div class="step"><div class="num">1</div><div><b>' + tt("Open Apps2Samsung") + '</b><span>' + tt("Version 3.0 or newer, on your phone or PC: the one you installed TV-Store with.") + '</span></div></div>'
                + '<div class="step"><div class="num">2</div><div><b>' + tt("Pick this TV, open TV-Store there") + '</b><span>' + esc(device ? tr('{0} at {1}', device, ip) : ip) + '.</span></div></div>'
                + '<div class="step"><div class="num">3</div><div><b>' + tt("Press Arm TV-Store") + '</b><span>' + tt("This screen turns green by itself. Nothing to type here.") + '</span></div></div></div>'
                + '<div class="waiting"><span class="spin"></span>' + tt("Waiting for your phone or PC… you can browse the catalog meanwhile.") + '</div></div>'
                + '<div class="wside"><div class="eyebrow">' + tt("Developer Mode") + '</div><h2>' + tt("Host PC IP: this TV") + '</h2>'
                + '<p>' + tt('Once armed, set Host PC IP to the TV’s own address, {0}, or to 127.0.0.1, in Apps › Developer Mode. TV-Store talks to the TV through that door either way. Arm first: your phone or PC needs it pointing at them until then.', ip) + '</p></div></div>';
            h += section('all', tr('Meanwhile, have a look around'), apps, false, false);
            pageEl.innerHTML = h; return;
        }

        // What the store has to say goes where the greeting stands (#126): as a line of its own above
        // it, one notice took the room of a whole row of cards. One at a time: a second one waits
        // until the first is answered, since as a line of its own it took that row after all.
        // What TV-Store says about its own version is not among them: selfAsk().
        var notes = [];
        // A breaking change in the catalog's format is announced 30 days ahead, so an up-to-date
        // TV-Store never sees this; one left behind keeps working on what it understands.
        if (catalogNewer) notes.push('<div class="notice bad">' + tt('The app catalog uses a newer format (version {0}) than this TV-Store understands. Update TV-Store from Apps2Samsung on a phone or PC (On the TV, Update). Until then some apps may be missing or shown wrongly; what it installs is still checked against the signed catalog.', catalogNewer) + '</div>');
        movedGroups().forEach(function (g) {
            if (movedSeen.indexOf(g.url) >= 0) return;
            // Three sentences, each whole: where it moved, what the catalog does, what to do about it.
            var one = g.apps.length === 1;
            var movedTo = g.source
                ? tr(one ? '{0} has moved to \u2018{1}\u2019.' : '{0} have moved to \u2018{1}\u2019.', names(g.apps), g.source.name)
                : tr(one ? '{0} has moved to the developer\u2019s own repository at {1}.' : '{0} have moved to the developer\u2019s own repository at {1}.', names(g.apps), g.domain);
            notes.push('<div class="notice row"><span>' + esc(movedTo + ' ' + tr(one ? 'The official catalog stops updating it soon.' : 'The official catalog stops updating them soon.') + ' ' + tr(g.source ? 'Take the updates from there to keep getting them.' : 'Add that repository to keep getting updates.')) + '</span>'
                + '<button class="btn f" data-k="movedadd:' + esc(g.url) + '" data-act="movedadd" data-url="' + esc(g.url) + '" data-fp="' + esc(g.fingerprint) + '" data-name="' + esc(g.apps[0].name) + '">' + tt(g.source ? 'Take updates from there' : 'Add source') + '</button>'
                + '<button class="btn f" data-k="movedlater:' + esc(g.url) + '" data-act="movedlater" data-url="' + esc(g.url) + '">' + tt("Not now") + '</button></div>');
        });
        var lead = !query && notes.length ? notes[0] : '';

        var opening = !hover;
        if (!hover || apps.indexOf(hover) < 0) hover = apps[0] || null;
        // The Selected card stays put (with the greeting and the chips) and the rows scroll under it,
        // so the description of the app under the remote always shows.
        if (!query) {
            h += '<div class="hero' + (lead ? '' : ' slim') + (settings.cardDesc ? ' short' : '') + '"><div class="greet">' + (lead || '') + '</div>' + SEL + '</div>';
            sel = selCard(hover);
            var space = spacePlug(), hubPlugs = plugsOn().filter(function (e) { return plugApps(e).length; });
            var cats = CATEGORY_ORDER.filter(function (c) { return !plugOfCat(c) && apps.some(function (x) { return x.category === c; }); });
            if (space) {
                // A plugin's space: its own greeting, the way back where the chips stand, the room
                // for its own code when it brings any, and its apps as lines of cards.
                var mine = plugApps(space);
                h = '<div class="hero"><div class="greet">' + plugGreet(space) + '</div>' + SEL + '</div>'
                    + '<div class="chips"><span class="chip f" tabindex="0" data-k="chip:all" data-chip="all">' + tt("‹ Back to TV-Store") + '</span></div>'
                    + (space.script ? '<div class="plugview f" tabindex="0" id="plugview" data-k="plugview" data-act="plugview" style="height:' + (plugFrameOf === space.id && plugFrameTall ? plugFrameTall : space.plugin.view ? space.plugin.view.height : 240) + 'px"></div>' : '')
                    + shead(space.plugin.heading || tr('Apps in {0}', space.plugin.name), mine.length) + '<div class="rows vscroll" id="rows">' + section(space.plugin.category, '', mine, true, false);
                if (mine.indexOf(hover) < 0) hover = mine[0] || null;
                sel = selCard(hover);
            } else {
            h += '<div class="chips"><span class="chip f' + (chip === 'all' ? ' on' : '') + '" tabindex="0" data-k="chip:all" data-chip="all">' + tt("All") + '</span>'
                + cats.map(function (c) { return '<span class="chip f' + (chip === c ? ' on' : '') + '" tabindex="0" data-k="chip:' + c + '" data-chip="' + c + '">' + esc(catName(c)) + '</span>'; }).join('') + '</div>';
            var open = '<div class="rows vscroll" id="rows">';
            h += srcChips();
            if (chip === 'all') {
                // The Hubs row comes first, so the store opens with the focus on a hub: the strip
                // starts there too. Later it is the hub the focus is on, while that hub is there.
                var hubIds = hubNow();
                if (opening && hubIds.length) hoverHub = hubIds[0];
                if (hoverHub && hubIds.indexOf(hoverHub) < 0) hoverHub = null;
                if (hoverHub) sel = hubSel(hoverHub);
                h += open;
                var pinnedNow = pinned(), vetro = vetroOnTv();
                // Hubs: other stores and spaces, each with its own card. Vetro (#102) stands here
                // while it is on the TV, a plugin (#206) while it is on and the catalog lists its apps.
                var hubs = (vetro ? 1 : 0) + hubPlugs.length;
                if (hubs) h += '<div class="sect"><div class="shead"><span class="t">' + tt("Hubs") + '</span><span class="n">' + hubs + '</span>'
                    + '<span class="hintline">' + tt("Other homes for apps, each in its own place") + '</span></div>'
                    + '<div class="strip" data-row="hubs"><div class="cards">' + (vetro ? vetroCard() : '') + hubPlugs.map(function (e) { return plugCard(e, plugApps(e).length); }).join('') + '</div></div></div>';
                if (pinnedNow.length) h += '<div class="sect"><div class="shead"><span class="t">' + tt("Pinned") + '</span><span class="n">' + pinnedNow.length + '</span>'
                    + '<span class="hintline">' + tt("Pin an app from its page, or from On the TV") + '</span></div>'
                    + '<div class="strip" data-row="pinned"><div class="cards">' + pinnedNow.map(function (p) { return pinCard(p.app, p.v); }).join('') + '</div></div></div>';
                // The newest apps, a row of their own before the categories (#178), left out when
                // the catalog gives no app a date.
                var fresh = recentlyAdded(apps);
                if (fresh.length) h += section('recent-added', tr('Recently added'), fresh, false, false);
                cats.forEach(function (c) {
                    var list = apps.filter(function (x) { return x.category === c; });
                    h += section(c, catName(c), list, false, list.length > 6);
                });
            } else {
                var inChip = apps.filter(function (x) { return x.category === chip; });
                h += shead(catName(chip), inChip.length) + open + section(chip, '', inChip, true, false);
            }
            }
        } else {
            // Name, description or developer (the heads match the author too since Apps2Samsung #906).
            var q = query.toLowerCase();
            var found = apps.filter(function (x) { return x.name.toLowerCase().indexOf(q) >= 0 || (x.description || '').toLowerCase().indexOf(q) >= 0 || (x.author || '').toLowerCase().indexOf(q) >= 0; });
            if (found.length && found.indexOf(hover) < 0) hover = found[0];
            h += '<div class="hero"><div class="greet"><h1>' + tt("Search") + '</h1><p>' + esc(found.length ? tr(found.length === 1 ? '{0} app matches \u201c{1}\u201d, by name, description or developer.' : '{0} apps match \u201c{1}\u201d, by name, description or developer.', found.length, query) : tr('Nothing matches \u201c{0}\u201d.', query)) + '</p></div>' + SEL + '</div>'
                + (found.length ? shead(tr('Results for “{0}”', query), found.length) : '') + '<div class="rows vscroll" id="rows">';
            sel = selCard(found.length ? hover : null);
            // Apps the catalog took out (#87) answer too, after the results, without an install.
            var gq = goneMatches(q);
            h += found.length ? section('search', '', found, true, false)
                : gq.length ? '' : '<div class="empty">' + tt('Nothing in the catalog matches “{0}”.', query) + '</div>';
            if (gq.length) h += '<div class="sect grid lines"><div class="shead"><span class="t">' + tt("No longer in the catalog") + '</span><span class="n">' + gq.length + '</span></div>'
                + '<div class="strip"><div class="cards">' + gq.map(goneCard).join('') + '</div></div></div>';
        }
        if (!apps.length) h += srcFilter !== 'all' && !query ? '<div class="empty">' + tt('{0} has no apps to show here.', sourceName(srcFilter)) + '</div>' : '<div class="empty">' + tt("No apps to show. The gear at the top has the Settings.") + '</div>';
        // Room after the last row, so it can stand where every other row stands.
        h += (!query && chip === 'all' ? '<div class="rowsend"></div>' : '') + '</div>';
        // Nothing but the app under the focus differs from what the page shows: the page stays as
        // it is. Building it again for every sheet that closes drew every icon anew and put the rows
        // back at their start (#126).
        if (h === was && $('rows')) { storeHtml = h; showSel(sel); return; }
        var at = was === null ? null : rowsPlace();
        storeHtml = h; selHtml = sel;
        pageEl.innerHTML = h.replace(SEL, function () { return sel; });
        plugMount();
        fitRows();
        putRowsBack(at);
        rowsMode = chip + '|' + query;
    }

    function goneCard(g) {
        return '<div class="card f dim" tabindex="0" data-k="card:gone:' + esc(g.key) + '" data-gone="' + esc(g.key) + '">'
            + tile(g, 68) + '<div class="nm">' + esc(g.name) + '</div><div class="mt">' + esc(g.pkg ? tr('On this TV') : catName(g.category)) + '</div><div class="badges">' + badge('b-warn', tr("Removed")) + '</div></div>';
    }

    // ---- the TV's own list of its apps, and removing one (#142) -------------------------------------
    // The service reads the list over the TV's developer connection (GET /tvapps): every app, also
    // the ones that are not in the catalog and the ones that came with the TV, each with its size and
    // the TV's own word on whether it can be removed. Removing goes the same way (POST /uninstall).
    var tvApps = null;         // [{ id, title, version, installed, size, removable }], null until read
    var tvAppsError = null;    // why it could not be read
    var tvAppsAt = 0, tvAppsAsking = false;
    function loadTvApps(force) {
        // A list that was read is good for a minute; one that could not be read is asked for again.
        if (tvAppsAsking || (!force && tvApps && !tvAppsError && Date.now() - tvAppsAt < 60000)) return;
        tvAppsAsking = true;
        xhr('GET', '/tvapps', null, function (err, res) {
            tvAppsAsking = false; tvAppsAt = Date.now();
            if (err || !res || !res.ok || !Array.isArray(res.apps)) tvAppsError = err ? err.message : (res && res.error) || tr('the service sent no list');
            else { tvApps = res.apps; tvAppsError = null; }
            if (view !== 'tv' || sheet) return;
            var at = document.activeElement && document.activeElement.getAttribute('data-k');
            renderPage();
            // The list brought an app it leaves out to the top, and nobody had picked a row yet: the
            // focus goes with the selection, or the row that had it would take the selection back.
            if (tvSelAuto && tvSel && at && at.indexOf('tv:') === 0) at = 'tv:' + tvSel.key;
            if (document.activeElement !== searchEl) focusKey(at) || focusFirst();
        }, null, 45000);
    }
    // While TV-Store installs, the TV's developer connection is taken and the list cannot be read
    // (the service answers BUSY). When the install is over, the page that said so asks again.
    function tvAppsAgain() { if (view === 'tv' && tvAppsError) loadTvApps(true); }
    function sizeText(bytes) { return !(bytes > 0) ? '' : bytes < 1048576 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : bytes < 1073741824 ? (bytes / 1048576).toFixed(1) + ' MB' : (bytes / 1073741824).toFixed(1) + ' GB'; }
    // The package an app of the TV's list is in: `AbCdEfGhIj.App` is in `AbCdEfGhIj`, an app that
    // came with the TV (`org.tizen.netflix-app`) is its own.
    function tvAppPkg(id) { var m = /^([A-Za-z0-9]{10})\.[^.]+$/.exec(id); return m ? m[1] : id; }
    function tvAppOf(pkg) {
        var list = tvApps || [];
        for (var i = 0; i < list.length; i++) if (list[i].id === pkg || tvAppPkg(list[i].id) === pkg) return list[i];
        return null;
    }
    // What the TV has besides the catalog's apps: the ones it lets go first, then its own.
    function otherOnTv() {
        var own = (selfInfo() || {}).packageId || '', gone = {}, out = [];
        goneOnTv().forEach(function (g) { gone[g.pkg] = true; });
        (tvApps || []).forEach(function (a) {
            var p = tvAppPkg(a.id);
            if (p === own || claimOf(p) || gone[p]) return;
            out.push({ key: 'tvapp:' + a.id, other: true, id: a.id, name: a.title || a.id, category: 'other', version: a.version, size: a.size, installed: a.installed, removable: a.removable, appId: appIds.hasOwnProperty(a.id) ? a.id : '' });
        });
        // The apps the platform has that the TV's own list leaves out: installed, they open by id,
        // and the TV shows them nowhere. Only against a list that was read. The TV's own software
        // (its ids, or files on the read-only part) stays out: there are hundreds of those.
        if (tvApps && !tvAppsError) {
            var had = {};
            platformApps.forEach(function (a) {
                var p = a.pkg || tvAppPkg(a.id);
                if (TV_OWN.test(a.id) || TV_OWN.test(p) || a.icon.indexOf('/usr/') === 0) return;
                if (p === own || claimOf(p) || gone[p] || had[p] || tvAppOf(p) || tvAppOf(a.id)) return;
                had[p] = true;
                out.push({ key: 'tvapp:' + a.id, other: true, unlisted: true, id: a.id, name: a.name || a.id, category: 'other', version: a.version, size: 0, installed: '', removable: true, appId: a.id });
            });
        }
        return out.sort(function (a, b) { return a.removable !== b.removable ? (a.removable ? -1 : 1) : byName(a, b); });
    }
    var TV_OWN = /^(org\.tizen\.|com\.samsung\.|com\.sec\.|org\.volt\.|com\.samsungtv\.|samsung\.)/i;
    function otherRow(o) {
        return '<div class="lrow f" tabindex="0" data-k="tv:' + esc(o.key) + '" data-tvapp="' + esc(o.key) + '">' + tile(o, 66)
            + '<div class="txt"><div class="nm">' + esc(o.name) + '</div><div class="mt">' + esc([o.version ? 'v' + o.version : '', sizeText(o.size)].filter(Boolean).join(' · ') || o.id) + '</div></div>'
            + (o.unlisted ? badge('b-mute', tr("Not in the TV’s list")) : o.removable ? '' : badge('b-mute', tr("Built in"))) + CHEV + '</div>';
    }
    function otherPanel(o) {
        return '<div class="panel" id="tvpanel"><div class="phead">' + tile(o, 96) + '<div style="min-width:0"><div class="nm">' + esc(o.name) + '</div><div class="mt">' + esc(o.id) + '</div></div></div>'
            + '<div class="table kv" style="margin-top:0">'
            + (o.version ? '<div class="trow"><span class="k">' + tt("Installed") + '</span><span class="v">v' + esc(o.version) + '</span></div>' : '')
            + (sizeText(o.size) ? '<div class="trow"><span class="k">' + tt("Size") + '</span><span class="v">' + sizeText(o.size) + '</span></div>' : '')
            + (o.installed ? '<div class="trow"><span class="k">' + tt("On this TV since") + '</span><span class="v">' + esc(o.installed.slice(0, 10)) + '</span></div>' : '')
            + '<div class="trow"><span class="k">' + tt("In the catalog") + '</span><span class="v">' + tt('No') + '</span></div></div>'
            + '<div class="btns" style="margin-top:18px">' + (o.appId ? '<button class="btn f" data-k="tvappopen" data-act="tvappopen">' + tt("Open") + '</button>' : '')
            + '<button class="btn grow danger f" data-k="tvremove" data-act="tvremove">' + tt("Uninstall") + '</button></div>'
            + '<div class="hint" style="text-align:left">' + tt(o.unlisted ? '{0} is installed, but the TV\u2019s own app list does not have it, so the TV\u2019s home screen and Apps menu do not show it. It opens from here. If it was put on a USB drive, the TV hides it while it does not see that drive: plug the drive in and restart the TV. Installing the app again also puts it back in the TV\u2019s list.' : o.removable ? '{0} is not in the catalog, so TV-Store cannot install it again.' : 'The TV lists {0} as one of its own apps. It may not let it go.', o.name) + '</div></div>';
    }
    // What Uninstall on the On the TV page is about: the selected row, whichever kind it is.
    function removeTarget() {
        var x = tvSel, a;
        if (!x) return null;
        if (x.other) return { id: x.id, appId: x.appId || '', name: x.name, tile: x, removable: x.removable, size: x.size, back: false };
        if (x.gone) { a = tvAppOf(x.pkg); return x.pkg ? { id: a ? a.id : x.pkg, name: x.name, tile: x, removable: a ? a.removable : true, size: a ? a.size : 0, back: false } : null; }
        if (isSelf(x)) return null;
        var v = x.variants[state(x).variant], pkg = tvPkg(v);
        a = tvAppOf(pkg);
        // unlisted: the TV's own list was read and does not have this app. Installing it again is what
        // puts it there, so the sheet offers that once the app is off the TV.
        return pkg ? { id: a ? a.id : pkg, appId: a ? '' : tvAppId(v) || '', name: x.name, tile: x, icon: v.icon, removable: a ? a.removable : true, size: a ? a.size : 0, back: true,
            unlisted: !a && !!tvApps && !tvAppsError, app: x, v: state(x).variant } : null;
    }
    function removeHtml() {
        var t = sheet.target, st = sheet.state;
        var h = '<div class="shd">' + tile(t.tile, 88, t.icon) + '<div style="min-width:0"><div class="nm">' + esc(t.name) + '</div><div class="mt">' + esc(t.id + (sizeText(t.size) ? ' · ' + sizeText(t.size) : '')) + '</div></div></div>';
        if (st === 'busy') return h + '<div class="waiting"><span class="spin"></span>' + tt('Removing {0} from this TV…', t.name) + '</div><div class="sfoot"><div class="hint">' + tt("This takes a few seconds.") + '</div></div>';
        if (st === 'done') return h + '<div class="notice info">' + esc(tr(sheet.already ? '{0} was no longer on this TV.' : '{0} is off this TV.', t.name) + (!sheet.already && sizeText(t.size) ? ' ' + tr('That frees {0}.', sizeText(t.size)) : '')
            + (t.unlisted ? ' ' + tr('Install it again and the TV\u2019s home screen and Apps menu show it.') : '')) + '</div>'
            + '<div class="sfoot"><div class="btns">' + (t.unlisted ? '<button class="btn primary grow f" data-k="removeagain" data-act="removeagain" data-default>' + tt("Install again") + '</button><button class="btn f" data-k="close" data-act="close">' + tt("Back") + '</button>' : '<button class="btn grow f" data-k="close" data-act="close" data-default>' + tt("Back") + '</button>') + '</div><div class="hint">' + tt("RETURN goes back.") + '</div></div>';
        // Code 132: the TV's app service has no record of the app, so nothing was removed, and an
        // install is what writes the record (the same in the 2018, 2019 and 2020 firmware). Said in
        // two sentences with the install as the way on, for a catalog app, which TV-Store can
        // install; the TV's whole answer is in the log.
        if (st === 'failed' && t.unlisted && /Code 132\b/.test(sheet.error || '')) return h + '<div class="sdesc">' + tt('The TV could not remove {0}.', t.name) + '</div><div class="notice">' + tt('Its own app list does not have this app, so it has nothing to remove. Install {0} again first: that puts it in the list, and after that it can be removed.', t.name) + '</div>'
            + '<div class="sfoot"><div class="btns"><button class="btn primary grow f" data-k="removeagain" data-act="removeagain" data-default>' + tt("Install again") + '</button><button class="btn f" data-k="removeyes" data-act="removeyes">' + tt("Try again") + '</button><button class="btn f" data-k="close" data-act="close">' + tt("Cancel") + '</button></div><div class="hint">' + tt('Code 132. The TV\u2019s full answer is in the TV-Store log.') + '</div></div>';
        h += '<div class="sdesc">' + tt('Uninstall {0} from this TV? The app goes, with everything it keeps on the TV: sign-ins, settings and downloads.', t.name) + '</div>';
        if (!t.removable) h += '<div class="notice">' + tt('The TV lists {0} as one of its own apps. It may refuse to remove it. If it does remove it, TV-Store cannot put it back: it would have to come from the TV\u2019s own Apps store again.', t.name) + '</div>';
        else h += '<div class="notice info">' + tt(t.back ? 'You can install it again from the store.' : '{0} is not in the catalog, so TV-Store cannot install it again.', t.name) + '</div>';
        if (st === 'failed') h += '<div class="notice bad">' + esc(sheet.error) + '</div>';
        return h + '<div class="sfoot"><div class="btns"><button class="btn grow danger f" data-k="removeyes" data-act="removeyes">' + tt(st === 'failed' ? 'Try again' : 'Uninstall') + '</button>'
            + '<button class="btn f" data-k="close" data-act="close" data-default>' + tt("Cancel") + '</button></div><div class="hint">' + tt("RETURN goes back without removing anything.") + '</div></div>';
    }
    function askRemove() {
        var t = removeTarget();
        if (t) openSheet({ mode: 'remove', target: t, state: 'ask' });
    }
    function doRemove() {
        var me = sheet;
        if (!me || me.mode !== 'remove' || me.state === 'busy') return;
        if (job && job.running) { me.state = 'failed'; me.error = tr('TV-Store is installing {0} right now. Try again when that is done.', job.app.name); renderSheet(); focusKey('close'); return; }
        me.state = 'busy'; renderSheet();
        // The token fresh from the service's folder, as before an upload's install: a service that
        // started again has a new one.
        withUploadToken(function () {
            xhr('POST', '/uninstall', { token: uploadToken, id: me.target.id, appId: me.target.appId || undefined }, function (err, res) {
                var ok = !err && res && res.ok;
                me.state = ok ? 'done' : 'failed';
                me.already = !!(ok && res.result && res.result.already);
                me.error = ok ? null : err ? err.message : (res && res.error) || tr('the service gave no reason');
                if (!ok && res && res.code === 'NO_TOKEN') me.error = tr(uploadTokenError ? 'TV-Store\u2019s screen could not show its service that it is the one asking ({0}). Close TV-Store, open it again and try once more.' : 'TV-Store\u2019s screen could not show its service that it is the one asking. Close TV-Store, open it again and try once more.', uploadTokenError);
                // What the platform lists now, and the TV's own list again: the row goes.
                readInstalled(function (map) {
                    setInstalled(map);
                    if (ok && tvApps) tvApps = tvApps.filter(function (a) { return a.id !== me.target.id && tvAppPkg(a.id) !== me.target.id; });
                    // The row is gone: back from the sheet goes to the list, not to the next app's Uninstall.
                    if (ok) { tvSel = null; tvSelAuto = true; returnFocus = null; }
                    renderHeader(); pushStore();
                    if (sheet === me) { renderSheet(true); if (!ok) focusKey('removeagain') || focusKey('close'); }
                    else { toast(ok ? tr('{0} is off this TV.', me.target.name) : tr('Could not remove {0}: {1}', me.target.name, me.error)); if (!sheet) { renderPage(); focusFirst(); } }
                    loadTvApps(true);
                });
            }, null, 120000);
        });
    }

    // ---- On the TV (C6) -----------------------------------------------------------------------------
    function goneRow(g) {
        return '<div class="lrow f" tabindex="0" data-k="tv:' + esc(g.key) + '" data-gone="' + esc(g.key) + '">' + tile(g, 66)
            + '<div class="txt"><div class="nm">' + esc(g.name) + '</div><div class="mt">' + esc(installed[g.pkg] ? tr('v{0} · no more updates', installed[g.pkg]) : tr('no more updates')) + '</div></div>'
            + badge('b-warn', tr("Removed")) + CHEV + '</div>';
    }
    function gonePanel(g) {
        var h = '<div class="panel" id="tvpanel"><div class="phead">' + tile(g, 96) + '<div style="min-width:0"><div class="nm">' + esc(g.name) + '</div><div class="mt">' + esc(catName(g.category) + (g.appId ? ' · ' + g.appId : '')) + '</div></div></div>'
            + '<div class="table kv" style="margin-top:0"><div class="trow"><span class="k">' + tt("Installed") + '</span><span class="v">' + esc(installed[g.pkg] ? 'v' + installed[g.pkg] : tr('Yes')) + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("In the catalog") + '</span><span class="v" style="color:#F0A020">' + esc(g.since ? tr('Removed on {0}', g.since) : tr('Removed')) + '</span></div></div>'
            + '<div class="btns" style="margin-top:18px"><button class="btn grow f" data-k="gonesheet" data-act="gonesheet">' + tt("Details") + '</button>'
            + (g.appId ? '<button class="btn f" data-k="goneopen" data-act="goneopen">' + tt("Open") + '</button>' : '')
            + (g.pkg ? '<button class="btn danger f" data-k="tvremove" data-act="tvremove">' + tt("Uninstall") + '</button>' : '') + '</div>'
            + '<div class="hint" style="text-align:left">' + esc(removedWhy(g)) + '</div>';
        return h + '</div>';
    }
    function goneHtml() {
        var g = sheet.entry;
        var h = '<div class="shd">' + tile(g, 88) + '<div style="min-width:0"><div class="nm">' + esc(g.name) + '</div><div class="mt">' + esc(catName(g.category) + ' · ' + (g.since ? tr('removed from the catalog on {0}', g.since) : tr('removed from the catalog'))) + '</div></div></div>';
        h += '<div class="badges">' + badge('b-warn', tr("Removed")) + (g.pkg ? badge('b-ok', installed[g.pkg] ? tr('On this TV · v{0}', installed[g.pkg]) : tr('On this TV')) : '') + '</div>';
        h += '<div class="notice">' + esc(removedWhy(g)) + '</div>';
        if (g.note) h += '<div class="sdesc">' + esc(g.note) + '</div>';
        if (g.pkg) h += '<div class="notice info">' + esc(tr(REMOVED_KEEPS)) + '</div>';
        h += '<div class="sfoot"><div class="btns">' + (g.appId ? '<button class="btn primary grow f" data-k="goneopen" data-act="goneopen" data-default>' + tt("Open") + '</button><button class="btn f" data-k="close" data-act="close">' + tt("Back") + '</button>'
            : '<button class="btn grow f" data-k="close" data-act="close" data-default>' + tt("Back") + '</button>') + '</div><div class="hint">' + tt("RETURN goes back.") + '</div></div>';
        return h;
    }
    // A catalog app that is installed while the TV's own list, which was read, does not have it: the
    // TV's home screen and Apps menu do not show it, and installing it again writes the record.
    function notListed(x) { if (isSelf(x) || !tvApps || tvAppsError) return false; var p = tvPkg(x.variants[state(x).variant]); return !!p && !tvAppOf(p); }
    function tvRow(x) {
        var st = state(x), v = x.variants[st.variant];
        var official = x.source === 'official';
        // An update of an app with several builds says which it is (Apps2Samsung#1252): in a group it can be a fork's.
        var which = x.variants.length > 1 ? (st.known ? v.label : st.owner) : '';
        var mt = st.update ? tr(official ? 'v{0} installed · v{1} in the catalog' : 'v{0} installed · v{1} in {2}', st.version, st.latest, x.sourceName) + (which ? ' (' + which + ')' : '')
            : (st.unknown ? tr(official ? 'Version not known · v{0} in the catalog' : 'Version not known · v{0} in {1}', st.latest, x.sourceName) : 'v' + (st.version || v.version)) + (x.variants.length > 1 ? ' · ' + (st.known ? v.label : tr('variant not known')) : '') + (sourcesOn() ? ' · ' + x.sourceName : '');
        return '<div class="lrow f" tabindex="0" data-k="tv:' + esc(x.key) + '" data-app="' + esc(x.key) + '">' + tile(x, 66, v.icon)
            + '<div class="txt"><div class="nm">' + esc(x.name) + '</div><div class="mt">' + esc(mt) + '</div></div>'
            + (isPinned(x, st.variant) ? badge('b-pin', tr("Pinned")) : '') + (notListed(x) ? badge('b-warn', tr("Not in the TV’s list")) : st.update ? badge('b-warn', tr("Update")) : st.unknown ? badge('b-mute', tr("Version not known")) : badge('b-ok', tr("Up to date"))) + CHEV + '</div>';
    }

    // What the page lists besides the catalog's apps, as it was last built: focus() looks a row up
    // in these. It asked for both lists again at every step of the remote, which goes through
    // every app on the TV and every app in the catalog (#126: moving through the other apps lagged).
    var tvGoneNow = [], tvOtherNow = [];
    function tvRowOf(list, key) { for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i]; return null; }
    function renderTv() {
        // The search box on this page searches this page (#126): the apps on the TV, by name (and
        // by description or developer for the catalog's, by id for the others). It used to jump to
        // the store and search the catalog.
        var q = query.toLowerCase();
        function has(text) { return String(text || '').toLowerCase().indexOf(q) >= 0; }
        var every = onTv(), everyGone = goneOnTv(), everyOther = otherOnTv();
        tvGoneNow = everyGone; tvOtherNow = everyOther;
        var all = !q ? every : every.filter(function (x) { return has(x.name) || has(x.description) || has(x.author); });
        // Apps the TV's own list leaves out stand first, in a group of their own: installing one again is what repairs it.
        var unl = all.filter(notListed);
        var ups = all.filter(function (x) { return state(x).update && unl.indexOf(x) < 0; }), ok = all.filter(function (x) { return !state(x).update && unl.indexOf(x) < 0; });
        var gone = !q ? everyGone : everyGone.filter(function (g) { return has(g.name); });
        var other = !q ? everyOther : everyOther.filter(function (o) { return has(o.name) || has(o.id); });
        var mine = other.filter(function (o) { return o.removable; }), builtIn = other.filter(function (o) { return !o.removable; });
        if (tvSel && tvSel.gone) tvSel = gone.filter(function (g) { return g.key === tvSel.key; })[0] || null;
        if (tvSel && tvSel.other) tvSel = other.filter(function (o) { return o.key === tvSel.key; })[0] || null;
        // TV-Store itself updates from a head (#41); an app that needs a certificate level this TV lacks waits too (#50).
        var doable = ups.filter(function (x) { var s = state(x), uv = x.variants[s.variant]; return !isSelf(x) && !signPlan(uv).missing && !settingsBlock(x, uv, s); });
        // The TV's own list comes after the page: an app it leaves out takes the selection nobody made.
        if (tvSelAuto && unl.length && unl.indexOf(tvSel) < 0) tvSel = null;
        if (!tvSel || (!tvSel.gone && !tvSel.other && all.indexOf(tvSel) < 0)) { tvSelAuto = true; tvSel = unl[0] || ups[0] || ok[0] || gone[0] || mine[0] || builtIn[0] || null; }
        var found = all.length + gone.length + other.length;
        var h = '<div class="tvtop"><div><h1>' + tt("On the TV") + '</h1><p>' + (q
            ? esc(found ? tr(found === 1 ? '{0} app on this TV matches \u201c{1}\u201d. RETURN shows them all again.' : '{0} apps on this TV match \u201c{1}\u201d. RETURN shows them all again.', found, query) : tr('Nothing on this TV matches \u201c{0}\u201d.', query))
            // Up to four sentences, each whole: the catalog's apps, their updates, the removed ones, the others.
            : esc((all.length
                ? tr(all.length === 1 ? '{0} catalog app is on this TV.' : '{0} catalog apps are on this TV.', all.length) + ' ' + (ups.length ? tr(ups.length === 1 ? 'One has a newer version in the catalog.' : '{0} have a newer version in the catalog.', ups.length) : tr('All up to date.'))
                : tr('No apps from the catalog on this TV yet.')) + (gone.length ? ' ' + tr(gone.length === 1 ? 'One app here was removed from the catalog.' : '{0} apps here were removed from the catalog.', gone.length) : '')
              + (other.length ? ' ' + tr(other.length === 1 ? 'One other app is listed below.' : '{0} other apps are listed below.', other.length) : ''))) + '</p></div>';
        // Not while searching: Update all is about every update, not about the ones the search shows.
        if (doable.length && armed() && !q) h += '<button class="btn primary f" data-k="updall" data-act="updall">' + (doable.length === 1 ? tt('Update {0}', doable[0].name) : doable.length === 2 ? tt('Update both') : tt('Update all {0}', doable.length)) + '</button>';
        h += '</div>';
        // The TV's own list could not be read: the catalog's apps still show, from what the platform lists.
        // Above the list (#126): at its end the note stood below the last app, where nothing takes
        // the focus, so with more apps than fit it was cut off by the bottom of the screen and the
        // reason at its end could not be read.
        var listNote = tvAppsError ? '<div class="notice">' + esc(tr('The TV\u2019s own list of apps could not be read, so the apps that are not in the catalog do not show here.') + ' ' + tvAppsError) + '</div>' : '';
        h += listNote;
        if (!found) { tvHtml = null; pageEl.innerHTML = h + '<div class="empty">' + tt(q ? 'RETURN shows every app on this TV again.' : 'Install something from the store and it shows up here, with its updates.') + '</div>'; return; }
        h += '<div class="tvcols"><div class="tvlist vscroll">';
        if (unl.length) h += '<div class="glabel warn">' + tt("Not in the TV’s list") + '<span class="n">' + unl.length + '</span></div><div class="group">' + unl.map(tvRow).join('') + '</div>';
        if (ups.length) h += '<div class="glabel warn">' + tt("Updates") + '<span class="n">' + ups.length + '</span></div><div class="group">' + ups.map(tvRow).join('') + '</div>';
        if (ok.length) h += '<div class="glabel">' + tt("Up to date") + '<span class="n">' + ok.length + '</span></div><div class="group">' + ok.map(tvRow).join('') + '</div>';
        if (gone.length) h += '<div class="glabel warn">' + tt("Removed from the catalog") + '<span class="n">' + gone.length + '</span></div><div class="group">' + gone.map(goneRow).join('') + '</div>';
        if (mine.length) h += '<div class="glabel">' + tt("Other apps") + '<span class="n">' + mine.length + '</span></div><div class="group">' + mine.map(otherRow).join('') + '</div>';
        if (builtIn.length) h += '<div class="glabel">' + tt("Built into the TV") + '<span class="n">' + builtIn.length + '</span></div><div class="group">' + builtIn.map(otherRow).join('') + '</div>';
        var panel = tvPanel(tvSel);
        h += '</div><div class="tvpanel"><div class="glabel">' + tt("Selected") + '</div>' + PANEL + '</div></div>';
        // Nothing but the selected app's panel differs from what the page shows: the page stays as
        // it is, like the store (#126). Built again for every sheet that closed, the list drew
        // every icon anew.
        if (h === tvHtml && pageEl.querySelector('.tvlist')) { showPanel(panel); return; }
        tvHtml = h; panelHtml = panel;
        pageEl.innerHTML = h.replace(PANEL, function () { return panel; });
    }

    // The selected app's panel takes this place in the On the TV page as it is built.
    var PANEL = '<!--panel-->', panelHtml = '';
    function showPanel(html) {
        var tp = $('tvpanel');
        if (!tp || (html === panelHtml)) return;
        tp.outerHTML = html; panelHtml = html;
    }
    function tvPanel(x) {
        if (!x) return '';
        if (x.gone) return gonePanel(x);
        if (x.other) return otherPanel(x);
        var st = state(x), v = x.variants[st.variant];
        var h = '<div class="panel" id="tvpanel"><div class="phead">' + tile(x, 96, v.icon) + '<div style="min-width:0"><div class="nm">' + esc(x.name) + '</div><div class="mt">' + esc(catName(x.category) + (v.appId ? ' · ' + v.appId : '')) + '</div></div></div>'
            + '<div class="table kv" style="margin-top:0"><div class="trow"><span class="k">' + tt("Installed") + '</span><span class="v">' + esc(st.unknown ? tr('Not known') : 'v' + st.version) + '</span></div>'
            + (sourcesOn() ? '<div class="trow"><span class="k">' + tt("Source") + '</span><span class="v">' + esc(x.sourceName) + '</span></div>' : '')
            + '<div class="trow"><span class="k">' + (x.source === 'official' ? tt('In the catalog') : tt('In {0}', x.sourceName)) + '</span><span class="v"' + (st.update ? ' style="color:#F0A020"' : '') + '>v' + esc(st.latest || v.version) + '</span></div>'
            + (notListed(x) ? '<div class="trow"><span class="k">' + tt("In the TV’s own list") + '</span><span class="v" style="color:#F0A020">' + tt('No') + '</span></div>' : '') + (x.variants.length > 1 ? '<div class="trow"><span class="k">' + tt("Variant") + '</span><span class="v">' + esc(st.known ? (st.byPin ? tr('{0} · pinned', v.label) : v.label) : tr('Not known: the builds share one package')) + '</span></div>' : '') + '</div>'
            + '<div class="btns" style="margin-top:18px">';
        if (st.update && st.known && !v.needsHead && fits(v) && (!isSelf(x) || selfCan(x)) && armed() && !signPlan(v).missing && !settingsBlock(x, v, st)) h += '<button class="btn primary grow f" data-k="tvupd" data-act="tvupd">' + tt("Update") + '</button>';
        else if (notListed(x)) h += '<button class="btn primary grow f" data-k="tvsheet" data-act="tvsheet">' + tt("Install again") + '</button>';
        else h += '<button class="btn grow f" data-k="tvsheet" data-act="tvsheet">' + tt("Details") + '</button>';
        if (v.appId) h += '<button class="btn f" data-k="tvopen" data-act="tvopen">' + tt("Open") + '</button>';
        // Pin (#102): the build on the TV goes to the Pinned row on the home screen too.
        h += '<button class="btn f" data-k="tvpin" data-act="tvpin">' + (isPinned(x, st.variant) ? tt("Unpin") : tt("Pin")) + '</button>';
        // Uninstall (#142). Not TV-Store itself: the service doing it would go with the app.
        if (!isSelf(x)) h += '<button class="btn danger f" data-k="tvremove" data-act="tvremove">' + tt("Uninstall") + '</button>';
        h += '</div>';
        var mvp = movedInfo(x);
        if (notListed(x)) h += '<div class="notice" style="margin:16px 0 0">' + tt('{0} is installed, but the TV\u2019s home screen and Apps menu do not show it. Install it again to put it back there. Until then it opens from here.', x.name) + '</div>';
        else if (mvp && !mvp.done) h += '<div class="hint" style="text-align:left">' + tt(mvp.source ? '{0} moved to \u2018{1}\u2019. Open Details to keep getting its updates.' : '{0} moved to {1}. Open Details to keep getting its updates.', x.name, mvp.source ? mvp.source.name : mvp.domain) + '</div>';
        else if (st.update && isSelf(x)) h += '<div class="hint" style="text-align:left">' + esc(tr(selfCan(x) ? SELF_TRY : SELF_HOW)) + '</div>';
        else if (st.update && v.needsHead) h += '<div class="hint" style="text-align:left">' + tt('{0} {1}: update it with Apps2Samsung on a phone or PC.', x.name, tr(v.needsHead)) + '</div>';
        else if (st.update && settingsBlock(x, v, st)) h += '<div class="hint" style="text-align:left">' + esc(settingsBlock(x, v, st) + ' ' + tr('Open Details for how to fill them in.')) + '</div>';
        else if (!st.known && x.variants.length > 1) h += '<div class="hint" style="text-align:left">' + tt('TV-Store cannot tell which build of {0} this is: the builds share one package. Open Details, pick your build and pin it; the pinned build is the one that gets updated.', x.name) + '</div>';
        else if (st.unknown) h += '<div class="hint" style="text-align:left">' + esc(tr(WEB_UNKNOWN)) + '</div>';
        return h + '</div>';
    }

    function renderPage() {
        renderHeader();
        appEl.className = unplug(appEl.className) + spaceClass();
        // "Descriptions on the cards": every card of the store is the taller one.
        pageEl.className = (pageEl.className || '').replace(/\s*\bcarddesc\b/g, '') + (settings.cardDesc ? ' carddesc' : '');
        if (view === 'tv') { storeHtml = null; renderTv(); } else { tvHtml = null; renderStore(); }
        selfAsk();
    }

    // ---- the sheet (C2, C3, C4, Settings) --------------------------------------------------------
    function openSheet(s) {
        if (popup) closePop();
        if (!sheet) returnFocus = document.activeElement && document.activeElement.getAttribute('data-k');
        sheet = s; renderSheet(true);
        // A fresh list of the plugged-in drives for the "Where to install" picker (#195).
        if (settings.usbInstall && (s.mode === 'app' || s.mode === 'upload')) refreshStorages();
    }
    function closeSheet(then) {
        if (sheet && sheet.mode === 'backup') endBackupOffer();
        sheet = null; confirmingAdult = false; certSel = null; certConfirm = false; certError = null; srcSel = null; srcConfirm = false; srcError = null; plugSel = null; plugAsk = null; plugError = null;
        sheetEl.className = 'sheet'; sheetEl.innerHTML = ''; appEl.className = 'app' + spaceClass();
        if (then) return then();
        renderPage(); focusKey(returnFocus) || focusFirst();
    }
    // Searches the store for `text` as if typed in the search box: the developer link in the sheet
    // lands on every app by that developer (Apps2Samsung #906 does the same on the phone and PC).
    function searchFor(text) {
        query = text; searchEl.value = text; view = 'install'; chip = 'all';
        renderPage(); focusFirst();
    }

    function renderSheet(focusDefault) {
        if (!sheet) return;
        var keep = !focusDefault && document.activeElement && document.activeElement.getAttribute('data-k');
        appEl.className = 'app behind' + spaceClass(); sheetEl.className = 'sheet on';
        if (sheet.mode === 'settings') sheetEl.innerHTML = settingsHtml();
        else if (sheet.mode === 'job') sheetEl.innerHTML = job && job.finished && job.ok ? doneHtml() : jobHtml();
        else if (sheet.mode === 'upload') sheetEl.innerHTML = uploadHtml();
        else if (sheet.mode === 'source') sheetEl.innerHTML = sourceHtml();
        else if (sheet.mode === 'plugins') sheetEl.innerHTML = pluginsHtml();
        else if (sheet.mode === 'plugin') sheetEl.innerHTML = pluginOfferHtml();
        else if (sheet.mode === 'gone') sheetEl.innerHTML = goneHtml();
        else if (sheet.mode === 'remove') sheetEl.innerHTML = removeHtml();
        else if (sheet.mode === 'backup') sheetEl.innerHTML = backupHtml();
        else if (sheet.mode === 'autoapps') sheetEl.innerHTML = autoAppsHtml();
        else if (sheet.mode === 'language') sheetEl.innerHTML = langHtml();
        else if (sheet.mode === 'restore') sheetEl.innerHTML = restoreHtml();
        else sheetEl.innerHTML = appHtml();
        if (!(keep && focusKey(keep))) {
            var d = sheetEl.querySelector('[data-default]') || sheetEl.querySelector('.f:not([disabled])');
            if (d) focus(d);
        }
    }

    function appHtml() {
        var x = sheet.app, st = state(x), v = x.variants[sheet.v];
        // The developer's name is a link: OK shows every app by them (#29, Apps2Samsung #906).
        var h = '<div class="shd">' + tile(x, 88, v.icon) + '<div style="min-width:0"><div class="nm">' + esc(x.name) + '</div><div class="mt">' + esc(catName(x.category)) + (sourcesOn() || x.source !== 'official' ? ' · ' + tt(x.source === 'official' ? 'from the official catalog' : 'from {0}', x.sourceName) : '')
            + (x.author ? ' · <span class="by f" tabindex="0" data-k="author" data-act="author" title="' + tt('All apps by {0}', x.author) + '">' + tt('by {0} ›', x.author) + '</span>' : '') + '</div></div></div>';
        if (x.description) h += '<div class="sdesc">' + esc(x.description) + '</div>';
        var b = '';
        if (st.installed) b += badge('b-ok', haveText(st) ? tr('Installed · {0}', haveText(st)) : tr("Installed"));
        if (st.update) b += badge('b-warn', tr("Update to v{0}", st.latest));
        else if (st.installed && st.unknown) b += badge('b-mute', tr('v{0} in the catalog', st.latest));
        if (x.adult) b += badge('b-warn', tr("Adults only (18+)"));
        if (x.root) b += badge('b-warn', tr("Gains root on the TV"));
        b += priceBadge(v.price);
        if (v.tizen) b += badge(fits(v) ? 'b-mute' : 'b-warn', tr('Tizen {0} or newer', v.tizen));
        if (v.certLevel === 'partner') b += badge(levelsHeld().partner ? 'b-mute' : 'b-warn', tr('Partner certificate'));
        if (b) h += '<div class="badges">' + b + '</div>';

        if (x.variants.length > 1) {
            var shown = x.variants.map(function (vv, i) { return i; });
            if (!sheet.all && x.variants.length > 4) shown = sheet.v < 4 ? [0, 1, 2, 3] : [0, 1, 2, sheet.v];
            h += '<div class="vhead"><span class="t">' + tt("Variant") + '</span><span class="h">' + tt('OK picks the build for your set \u00b7 Right goes to the buttons') + '</span></div><div class="vbox"><div class="vscroll" id="vscroll">'
                + shown.map(function (i) {
                    var vv = x.variants[i], inst = st.installed && st.known && st.variant === i;
                    return '<div class="var f' + (i === sheet.v ? ' sel' : '') + '" tabindex="0" data-k="var:' + i + '" data-var="' + i + '"' + (i === sheet.v ? ' data-default' : '') + '>'
                        + '<span class="radio"></span><span class="vl">' + esc(vv.label) + '</span>'
                        + (inst ? badge('b-ok', tr("on the TV")) : '') + (isPinned(x, i) ? badge('b-pin', tr("Pinned")) : '') + (vv.needsHead ? badge('b-mute', tr("Phone or PC")) : '') + (fits(vv) ? '' : badge('b-warn', tr("Needs Tizen {0}", vv.tizen))) + (vv.certLevel === 'partner' ? badge('b-mute', tr("Partner")) : '')
                        + '<span class="vv">' + esc(verOf(vv) ? 'v' + verOf(vv) : '') + '</span></div>';
                }).join('') + '</div></div>';
            if (!sheet.all && x.variants.length > 4) h += '<span class="link f" tabindex="0" data-k="allvars" data-act="allvars">' + tt('Show all {0} variants ›', x.variants.length) + '</span>';
        }

        var label = st.installed && st.known && st.variant === sheet.v ? (st.update ? tr("Update to v{0}", verOf(v)) : tr("Reinstall")) : (st.installed ? tr("Install this variant") : tr("Install on this TV"));
        // Version (#168): Stable or Beta, when this build has a beta and "Show beta versions" is on.
        // Stable is what is selected, unless the TV runs the beta. Left and right go between the two.
        var bt = betaOf(v);
        if (bt) {
            var mine = st.installed && st.known && st.variant === sheet.v, have = mine ? installed[tvPkg(v)] || '' : '';
            if (typeof sheet.beta !== 'boolean') sheet.beta = !!(mine && st.beta);
            h += '<div class="vhead"><span class="t">' + tt("Version") + '</span><span class="h">' + tt('A beta is the developer\u2019s test version') + '</span></div><div class="vbox chans">'
                + [['stable', 'Stable', v.version], ['beta', 'Beta', bt.version]].map(function (c) {
                    var on = (c[0] === 'beta') === sheet.beta, here = !!have && !newer(have, c[2]) && !newer(c[2], have);
                    return '<div class="var f' + (on ? ' sel' : '') + '" tabindex="0" data-k="ch:' + c[0] + '" data-ch="' + c[0] + '"><span class="radio"></span><span class="vl">' + tt(c[1]) + '</span>'
                        + (here ? badge('b-ok', tr("on the TV")) : '') + '<span class="vv">' + esc(c[2] ? 'v' + c[2] : '') + '</span></div>';
                }).join('') + '</div>';
            var target = sheet.beta ? bt.version : v.version;
            if (have) label = newer(target, have) ? (sheet.beta ? tr('Update to v{0} (beta)', target) : tr("Update to v{0}", target)) : newer(have, target) ? tr("Go back to v{0}", target) : tr("Reinstall");
            else if (sheet.beta) label = tr('Install the beta, v{0}', target);
        }
        // The same package came from another source (#82): installing this copy moves the app here,
        // and the button says so; that press is the explicit yes the service wants.
        var elsewhere = heldElsewhere(x, v);
        if (elsewhere) label = tr('Install from {0} instead', x.sourceName);
        var me = isSelf(x) && !selfCan(x), plan = signPlan(v);
        if (!me && fits(v) && !v.needsHead && armed()) h += signWithHtml(v, plan);
        if (me) h += '<div class="notice">' + tt(SELF_HOW) + '</div>';
        else if (isSelf(x)) h += '<div class="notice">' + esc(tr(SELF_TRY)) + '</div>';
        else if (!fits(v)) h += '<div class="notice">' + tt(x.variants.some(fits) ? '{0} asks for Tizen {1} or newer, and this TV runs Tizen {2}. The TV would refuse it, so pick a build above that fits this set.' : '{0} asks for Tizen {1} or newer, and this TV runs Tizen {2}. The TV would refuse it.', x.name + (x.variants.length > 1 ? ' (' + v.label + ')' : ''), v.tizen, tvTizen) + '</div>';
        else if (v.needsHead) h += '<div class="notice">' + tt('{0} {1}, which this TV cannot do yet. Install it with Apps2Samsung on a phone or PC.', x.name, tr(v.needsHead)) + '</div>';
        else if (!armed()) h += '<div class="notice">' + tt('Not armed yet. In Apps2Samsung 3.0 or newer on your phone or PC, pick this TV, open TV-Store and press Arm TV-Store once; after that every install runs here.') + '</div>';
        else if (plan.missing) h += '<div class="notice">' + esc(missingLevelText(x.name, plan)) + '</div>';
        var setBlock = !me && fits(v) && !v.needsHead ? settingsBlock(x, v, st) : '';
        if (!me && fits(v) && !v.needsHead) h += appSettingsHtml(x, v, st);
        if (elsewhere && !me) h += '<div class="notice">' + tt(v.webVersion ? '{0} on this TV came from {1}. Installing this copy from {2} replaces it, and its updates come from {2} from then on.' : '{0} on this TV (v{3}) came from {1}. Installing this copy from {2} replaces it, and its updates come from {2} from then on.', x.name, elsewhere, x.sourceName, installed[tvPkg(v)]) + '</div>';
        var mv = movedInfo(x);
        if (mv && !mv.done) h += '<div class="notice row"><span>' + esc(tr(mv.source ? 'The developer moved {0} to \u2018{1}\u2019.' : 'The developer moved {0} to their own repository at {1}.', x.name, mv.source ? mv.source.name : mv.domain) + ' ' + tr('The official catalog stops updating it soon.') + ' ' + tr(st.installed ? (mv.source ? 'Take its updates from there.' : 'Add that repository to keep getting updates.') : 'Add that repository to install it from there.')) + '</span>'
            + '<button class="btn f" data-k="movedadd" data-act="movedadd" data-url="' + esc(mv.url) + '" data-fp="' + esc(mv.fingerprint) + '" data-name="' + esc(x.name) + '">' + tt(mv.source ? 'Take updates from there' : 'Add source') + '</button></div>';
        else if (mv && mv.done) h += '<div class="notice info">' + tt('{0} moved to \u2018{1}\u2019; its updates come from there now.', x.name, mv.source.name) + '</div>';
        if (x.source !== 'official') h += '<div class="notice info">' + tt('From {0}, an independent repository you added. Its signature says the files come from its publisher; Apps2Samsung has not reviewed them.', x.sourceName) + '</div>';
        var can = !v.needsHead && fits(v) && !me && armed() && !plan.missing && !setBlock && !(job && job.running);
        // Where to install (#195), EXPERIMENTAL: only with the switch on, a drive plugged in and an
        // app that can be installed at all.
        h += storePicker(x, v, can, false);
        var usbChosen = can && usbTarget(x, v);
        h += '<div class="sfoot"><div class="btns"><button class="btn primary grow f" data-k="install" data-act="install"' + (can ? (x.variants.length > 1 ? '' : ' data-default') : ' disabled') + '>'
            + esc(me ? tr(st.update ? 'Update from a phone or PC' : 'Reinstall from a phone or PC') : !fits(v) ? tr('Needs Tizen {0} or newer', v.tizen) : v.needsHead ? tr('Install from a phone or PC') : setBlock ? tr('Fill in its settings first') : plan.missing ? tr(plan.level === 'partner' ? 'Needs a Partner certificate' : 'Needs a Public certificate') : job && job.running ? tr("Another install is running") : usbChosen ? tr("Install on the USB drive") : label) + '</button>';
        if (st.installed && x.variants[st.variant].appId) h += '<button class="btn f" data-k="open" data-act="open">' + tt("Open") + '</button>';
        // Pin this build to the top of the store (#29); for a one-build app the button pins the app.
        h += '<button class="btn f" data-k="pin" data-act="pin">' + (isPinned(x, sheet.v) ? tt("Unpin") : tt("Pin")) + '</button>';
        if (st.installed && !st.known && x.variants.length > 1) h = h.replace('<div class="sfoot">', '<div class="notice">' + tt(st.version ? 'Your TV has {0} v{1}, but TV-Store cannot tell which build. Pick yours above.' : 'Your TV has {0}, but TV-Store cannot tell which build. Pick yours above.', x.name, st.version) + '</div><div class="sfoot">');
        if (st.installed && st.unknown && !me) h = h.replace('<div class="sfoot">', '<div class="notice">' + esc(tr(WEB_UNKNOWN)) + '</div><div class="sfoot">');
        // Came from a phone or PC (TV-Store never installed this package): the TV keeps that device's
        // certificate, and an update from here may need the old copy removed first (#44).
        var fromHead = can && st.installed && v.packageId && !installedFile.hasOwnProperty(tvPkg(v));
        // With more than one build the line names the picked one (#185): Right from a row far down
        // the list goes to Install while the picked row has scrolled out of sight.
        h += '</div><div class="hint">' + (fromHead ? tt('Installed from a phone or PC. RETURN goes back.') : can ? (x.variants.length > 1 ? tt('Installs {0}. RETURN goes back.', v.label) : tt('Takes about a minute. RETURN goes back to the store.')) : tt('RETURN goes back to the store.')) + '</div></div>';
        return h;
    }

    // Sign with (#50): only when the TV holds both levels; otherwise there is nothing to choose and
    // the plan is said in one line where it matters (a Partner app on a Public-only TV).
    function signWithHtml(v, plan) {
        if (iplugSigns()) return '';   // the installer on this TV signs with its own
        var held = levelsHeld();
        if (!(held.public && held.partner)) return '';
        var choice = certChoiceOf(v) || 'auto';
        var auto = plan.by === 'chosen' ? signPlan(v, true) : plan;
        var why = auto.by === 'catalog' ? tr('Automatic: Partner, the catalog says this app needs it')
            : auto.by === 'remembered' ? tr(auto.level === 'partner' ? 'Automatic: Partner, the certificate this app was installed with ({0})' : 'Automatic: Public, the certificate this app was installed with ({0})', auto.name)
            : auto.by === 'manifest' ? tr('Automatic: Partner, the package asks for partner-level rights') : tr('Automatic: Public');
        return '<div class="vhead"><span class="t">' + tt("Sign with") + '</span><span class="h">' + esc(why) + '</span></div><div class="chips" style="margin-bottom:0">'
            + [['auto', 'Automatic'], ['public', 'Public'], ['partner', 'Partner']].map(function (o) {
                return '<div class="chip f' + (o[0] === choice ? ' on' : '') + '" tabindex="0" data-k="cert:' + o[0] + '" data-cert="' + o[0] + '">' + tt(o[1]) + '</div>';
            }).join('') + '</div>';
    }
    function missingLevelText(name, plan) {
        if (plan.level === 'partner') return tr(plan.by === 'chosen' ? '{0} needs a Partner certificate (your choice), and this TV only has a Public one.' : '{0} needs a Partner certificate, and this TV only has a Public one.', name) + ' ' + tr(PARTNER_HOW);
        return tr('Public was chosen for {0}, and this TV only has a Partner certificate. Arm it again from a phone or PC with a Public one, or pick Partner.', name);
    }

    // The file a phone or PC sent (#30), as the app the install screens show: one build, no catalog.
    function uploadApp(up) {
        var ids = up.ids || {}, v = variant(up.name, up.name, '', ids.version, ids.appId, ids.packageId, ids.requiredVersion);
        v.upload = up.id; v.manifestPartner = !!ids.partner;
        return { key: 'upload:' + up.id, name: ids.name || up.name.replace(/\.(wgt|tpk|apk)$/i, ''), category: 'other', description: '', author: '', variants: [v], needsHead: null, adult: false, root: false };
    }
    // An Android app that was sent in (0.3.81). TV-Store reads nothing from it and signs nothing: the
    // installer on this TV that takes Android apps makes a Tizen package of it and installs that.
    function uploadApkHtml(up, x) {
        var can = iplugApk() && !uploadTokenError && !(job && job.running), who = iplugOn() ? iplug().name : '';
        var h = '<div class="shd">' + tile(x, 88) + '<div style="min-width:0"><div class="nm">' + esc(x.name) + '</div><div class="mt">' + tt('Sent from {0} \u00b7 {1} MB', up.from, (up.size / 1048576).toFixed(1)) + '</div></div></div>'
            + '<div class="sdesc">' + tt('An Android app arrived from a phone or PC in your network. It is not from the Apps2Samsung catalog, so TV-Store cannot check it. Install it only if you sent it yourself or know where it came from.') + '</div>'
            + '<div class="badges">' + badge('b-root', tr("Android app")) + '</div>'
            + '<div class="table kv"><div class="trow"><span class="k">' + tt("File") + '</span><span class="v">' + esc(up.name) + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Installed by") + '</span><span class="v">' + esc(iplugApk() ? tr('{0}, an installer on this TV', who) : tr('nothing on this TV yet')) + '</span></div>'
            + '<div class="trow"><span class="k">SHA-256</span><span class="v mono">' + esc(String(up.sha256).slice(0, 20)) + '\u2026</span></div></div>';
        if (uploadTokenError) h += '<div class="notice">' + tt('TV-Store could not read its upload key on this TV ({0}), so it cannot confirm uploads here.', uploadTokenError) + '</div>';
        else if (!iplugApk()) h += '<div class="notice">' + esc(tr('TV-Store does not install Android apps by itself.') + ' ' + (iplugOn() ? tr('An installer on this TV that takes them does: {0} is on, but does not take Android apps.', who) : iplug() ? tr('An installer on this TV that takes them does: {0} is on this TV, turned off: its switch is under Settings, Plugins.', iplug().name) : tr('An installer on this TV that takes them does: this TV has none.')) + ' ' + tr('The file keeps waiting.')) + '</div>';
        else h += '<div class="notice info">' + tt('{0} makes a Tizen package of this Android app and installs it. Whether the app then runs on this TV is up to {0}.', who) + '</div>';
        return h + '<div class="sfoot"><div class="btns"><button class="btn primary grow f" data-k="upinstall" data-act="upinstall"' + (can ? ' data-default' : ' disabled') + '>' + (job && job.running ? tr("Another install is running") : !iplugApk() ? tr("Needs an installer for Android apps") : tr("Install on this TV")) + '</button>'
            + '<button class="btn f" data-k="close" data-act="close"' + (can ? '' : ' data-default') + '>' + tt("Not now") + '</button><button class="btn danger f" data-k="updiscard" data-act="updiscard">' + tt("Discard") + '</button></div>'
            + '<div class="hint">' + tt(iplugApk() ? 'Handed to {0} as it is. RETURN keeps the file waiting.' : 'RETURN keeps the file waiting.', who) + '</div></div>';
    }
    function uploadHtml() {
        var up = upload;
        if (!up) return '<div class="shd"><div><div class="nm">' + tt("Nothing waiting") + '</div><div class="mt">' + tt("The file is no longer on the TV.") + '</div></div></div>'
            + '<div class="sfoot"><div class="btns"><button class="btn grow f" data-k="close" data-act="close" data-default>' + tt("Back to the store") + '</button></div></div>';
        var ids = up.ids || {}, x = uploadApp(up), have = ids.packageId && installed.hasOwnProperty(ids.packageId) ? installed[ids.packageId] : null;
        if (ids.kind === 'apk') return uploadApkHtml(up, x);
        var h = '<div class="shd">' + tile(x, 88) + '<div style="min-width:0"><div class="nm">' + esc(x.name) + '</div><div class="mt">' + esc(tr('Sent from {0} · {1} MB', up.from, (up.size / 1048576).toFixed(1))) + '</div></div></div>';
        h += '<div class="sdesc">' + tt('A file arrived from a phone or PC in your network. It is not from the Apps2Samsung catalog, so TV-Store cannot check it. Install it only if you sent it yourself or know where it came from.') + '</div>';
        var b = '';
        if (have !== null) b += newer(ids.version, have) ? badge('b-warn', tr("Update from v{0}", have)) : badge('b-ok', tr("Installed · v{0}", have));
        if (ids.partner) b += badge(levelsHeld().partner ? 'b-mute' : 'b-warn', tr('Asks for partner-level rights'));
        // The TV has another app under this package id (#84): a file sent in has no catalog entry to
        // derive an id of its own from, so installing it replaces that app.
        var others = ids.packageId && tvNames[ids.packageId] || [], same = !ids.name || !others.length || others.some(function (n) { return String(n).trim().toLowerCase() === String(ids.name).trim().toLowerCase(); });
        if (b) h += '<div class="badges">' + b + '</div>';
        if (!same) h += '<div class="notice">' + esc(tr('Already on your TV: {0}. It has the same package id, so installing this file replaces it.', others[0])) + '</div>';
        h += '<div class="table kv"><div class="trow"><span class="k">' + tt("File") + '</span><span class="v">' + esc(up.name) + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Application") + '</span><span class="v">' + esc((ids.appId || ids.packageId || tr('unknown')) + (ids.version ? ' · v' + ids.version : '')) + '</span></div>'
            + (ids.requiredVersion ? '<div class="trow"><span class="k">' + tt("Asks for") + '</span><span class="v">' + esc(tvTizen ? tr('Tizen {0} or newer · this TV runs Tizen {1}', ids.requiredVersion, tvTizen) : tr('Tizen {0} or newer', ids.requiredVersion)) + '</span></div>' : '')
            + '<div class="trow"><span class="k">SHA-256</span><span class="v mono">' + esc(String(up.sha256).slice(0, 20)) + '…</span></div></div>';
        var plan = signPlan(x.variants[0]);
        if (armed() && !uploadTokenError && fits(x.variants[0])) h += signWithHtml(x.variants[0], plan);
        if (!armed()) h += '<div class="notice">' + tt('Not armed yet. In Apps2Samsung on your phone or PC, pick this TV, open TV-Store and press Arm TV-Store once; the file keeps waiting.') + '</div>';
        else if (uploadTokenError) h += '<div class="notice">' + tt('TV-Store could not read its upload key on this TV ({0}), so it cannot confirm uploads here. Install the file with Apps2Samsung on a phone or PC instead.', uploadTokenError) + '</div>';
        else if (!fits(x.variants[0])) h += '<div class="notice">' + esc(tr('This file asks for Tizen {0} or newer, and this TV runs Tizen {1}. The TV would refuse it.', ids.requiredVersion, tvTizen)) + '</div>';
        else if (plan.missing) h += '<div class="notice">' + esc(missingLevelText(x.name, plan)) + '</div>';
        else if (ids.partner && !levelsHeld().partner) h += '<div class="notice info">' + esc(tr('This file asks for partner-level rights, and this TV only has a Public certificate. It will install, but those parts of the app will not work.') + ' ' + tr(PARTNER_HOW)) + '</div>';
        var can = armed() && !uploadTokenError && fits(x.variants[0]) && !plan.missing && !(job && job.running);
        // Where to install (#195): the same picker as on an app's page. A phone or PC that sent the
        // file for a USB drive (Apps2Samsung#1275) has the drive picked already; OK here still decides.
        h += storePicker(x, x.variants[0], can, up.usb === true);
        if (up.usb === true && can && !usbReading && !usbOffered(x, x.variants[0])) h += '<div class="notice info">' + esc(tr(!settings.usbInstall ? 'This file was sent for a USB drive, but installing to a USB drive is off on this TV. Turn it on in Settings, or install it on the TV’s storage.' : !usbDrives.length ? 'This file was sent for a USB drive, but no drive is plugged in. Plug one in, or install it on the TV’s storage.' : 'This file was sent for a USB drive, but it cannot go there. It installs on the TV’s storage.')) + '</div>';
        h += '<div class="sfoot"><div class="btns"><button class="btn primary grow f" data-k="upinstall" data-act="upinstall"' + (can ? ' data-default' : ' disabled') + '>' + esc(job && job.running ? tr("Another install is running") : !fits(x.variants[0]) ? tr('Needs Tizen {0} or newer', ids.requiredVersion) : plan.missing ? tr('Needs a {0} certificate', levelName(plan.level)) : can && usbTarget(x, x.variants[0]) ? tr("Install on the USB drive") : tr("Install on this TV")) + '</button>'
            + '<button class="btn f" data-k="close" data-act="close"' + (can ? '' : ' data-default') + '>' + tt("Not now") + '</button><button class="btn danger f" data-k="updiscard" data-act="updiscard">' + tt("Discard") + '</button></div>'
            + '<div class="hint">' + esc(levelsHeld().public && levelsHeld().partner ? tr('Signed with your {0} certificate, like every install. RETURN keeps the file waiting.', levelName(plan.level)) : tr('Signed with your certificate, like every install. RETURN keeps the file waiting.')) + '</div></div>';
        return h;
    }

    var STEPS = [['Downloaded', 'Downloading'], ['Checked and signed for this TV', 'Checking and signing'], ['Installed on the TV', 'Installing on the TV'], ['Ready to open', 'Ready to open']];
    function jobHtml() {
        var x = job.app, v = job.v, upd = job.update;
        var done = job.step, pct = Math.min(100, Math.round((done / 4) * 100 + (job.running && done < 3 ? 8 : 0)));
        var h = '<div class="shd">' + tile(x, 88, v.icon) + '<div style="min-width:0"><div class="nm">' + esc(x.name) + '</div><div class="mt">' + esc(v.label + (verOf(v) ? ' · v' + verOf(v) : '')) + '</div></div></div>';
        h += '<div class="prog"><div class="top"><b>' + tt(job.error ? (upd ? 'Update failed' : 'Install failed') : (upd ? 'Updating…' : 'Installing…')) + '</b><span>' + (job.error ? '' : tt('step {0} of 4', Math.min(done + 1, 4))) + '</span></div>'
            + '<div class="bar' + (job.error ? ' bad' : '') + '"><i style="width:' + (job.error ? 100 : pct) + '%"></i></div></div>';
        h += '<div class="table">' + STEPS.map(function (s, i) {
            var cls, ico, side = '';
            if (i < done) { ico = '<span class="ico done">' + CHECK + '</span>'; cls = ''; }
            else if (i === done && job.error) { ico = '<span class="ico fail">' + CROSS + '</span>'; cls = ''; }
            else if (i === done && job.running) { ico = '<span class="ico run"></span>'; cls = ''; }
            else { ico = '<span class="ico wait"></span>'; cls = ' pending'; }
            if (i === 0 && v.upload) s = ['Received from your phone or PC', 'Picking up the file'];
            if (i === 0) side = job.bytes ? (job.bytes / 1048576).toFixed(1) + ' MB' : '';
            if (i === 1) side = job.certificate ? tr('with {0}', job.certificate) : job.plan && (levelsHeld().public && levelsHeld().partner || job.plan.by === 'catalog') ? tr('with your {0} certificate', levelName(job.plan.level)) : tr('with your certificate');
            if (i === 2) side = job.error ? '' : tr(job.replace ? 'the old copy goes first' : 'the TV is doing this part');
            return '<div class="trow' + cls + '">' + ico + '<span style="flex:1">' + tt(i < done ? s[0] : s[1]) + '</span><span class="v">' + esc(side) + '</span></div>';
        }).join('') + '</div>';
        // A failure that is not a question (another app has the id, another certificate): the log is
        // what a bug report needs, so its code is right here instead of at the end of Settings.
        var plainFail = job.error && !(job.code === 'PACKAGE_ID_TAKEN' && !job.replaceOther) && !(job.code === 'CERT_MISMATCH' && !job.replace && !isSelf(job.app));
        if (job.error) h += '<div class="notice bad">' + esc(job.error) + '</div>' + (plainFail && logUrl() ? logBlock() : '');
        else if (isSelf(job.app)) h += '<div class="notice">' + esc(tr(job.auto ? SELF_AUTO : SELF_TRY)) + '</div>';
        else h += '<div class="notice info">' + tt(upd ? 'You can keep browsing with RETURN; the update carries on in the background and the app shows up under On the TV when it is in.' : 'You can keep browsing with RETURN; the install carries on in the background and the app shows up under On the TV when it is in.') + '</div>';
        h += '<div class="sfoot"><div class="btns">';
        if (job.error && job.code === 'PACKAGE_ID_TAKEN' && !job.replaceOther) h += '<button class="btn f" data-k="close" data-act="close" data-default>' + tt("Cancel") + '</button><button class="btn danger f" data-k="replaceother" data-act="replaceother">' + tt("Replace it") + '</button>';
        else if (job.error && job.code === 'CERT_MISMATCH' && !job.replace && !isSelf(job.app)) h += '<button class="btn primary grow f" data-k="replacejob" data-act="replacejob" data-default>' + tt("Remove the old copy and install again") + '</button><button class="btn f" data-k="close" data-act="close">' + tt("Keep the old copy") + '</button>';
        else if (job.error) h += '<button class="btn primary grow f" data-k="retryjob" data-act="retryjob" data-default>' + tt("Try again") + '</button><button class="btn f" data-k="close" data-act="close">' + tt("Back to the store") + '</button>';
        else h += '<button class="btn grow f" data-k="close" data-act="close" data-default>' + tt("Keep browsing") + '</button>';
        h += '</div>' + waitLine(job) + '<div class="hint mono">' + esc(job.line || '') + '</div></div>';
        return h;
    }

    function doneHtml() {
        var x = job.app, v = job.v, secs = Math.max(1, Math.round((job.ended - job.started) / 1000));
        var more = updates();
        var h = '<div class="donehead"><div class="tw">' + tile(x, 150) + '<span class="ico done bigok">' + CHECK.replace('width="18" height="18"', 'width="30" height="30"') + '</span></div>'
            + '<h2>' + tt('{0} is on your TV', x.name) + '</h2><p>' + esc(job.update ? tr('Updated to v{0}. You will find it in the Apps row, right where it was.', verOf(v) || '') : tr('Installed v{0}. You will find it in the Apps row.', verOf(v) || '')) + '</p></div>';
        // Installed beside another app that has its package id (#84): say so, or it looks like that app went.
        if (job.renamed && job.renamed.why === 'collision') h += '<div class="notice info" style="margin-top:24px">' + esc(job.renamed.other ? tr('Installed as a separate app, because {0} already uses this id.', job.renamed.other) : tr('Installed as a separate app, because another app already uses this id.')) + '</div>';
        h += '<div class="table kv" style="margin-top:' + (job.renamed && job.renamed.why === 'collision' ? 16 : 38) + 'px"><div class="trow"><span class="k">' + tt("Variant") + '</span><span class="v">' + esc(v.label) + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Took") + '</span><span class="v">' + tt('{0} seconds', secs) + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("Signed with") + '</span><span class="v">' + esc(job.certificate ? job.certificate + (job.level === 'partner' || job.level === 'public' ? ' (' + levelName(job.level) + ')' : '') : tr('your certificate')) + '</span></div></div>';
        // The heads end an install the same way: a thank-you and the Ko-fi link, as a QR here.
        h += '<div class="qrrow">' + qr(KOFI, 150) + '<div><b>' + tt("That was easy, right?") + '</b><span>' + tt("Scan the code to buy me a beer.") + '</span></div></div>';
        h += '<div class="sfoot"><div class="btns">' + (v.appId ? '<button class="btn primary grow f" data-k="openjob" data-act="openjob" data-default>' + tt('Open {0}', x.name) + '</button>' : '')
            + '<button class="btn' + (v.appId ? '' : ' grow') + ' f" data-k="close" data-act="close">' + tt("Back to the store") + '</button></div>';
        if (queue.length) h += '<div class="hint">' + tt(queue.length > 1 ? 'Next up: {0} and {1} more. It starts in a moment.' : 'Next up: {0}. It starts in a moment.', queue[0].name, queue.length - 1) + '</div>';
        else if (more.length) h += '<div class="hint">' + (more.length === 1 ? tt('One more update is waiting: {0}. Find it under On the TV.', more[0].name) : tt('{0} more updates are waiting. Find them under On the TV.', more.length)) + '</div>';
        return h + '</div>';
    }

    // Whether this TV starts the service by itself (#158): what the service wrote down the last
    // time it was started shortly after the TV, with nobody asking it anything. A reporter reads
    // this line out; it is the only way to know per model.
    function bootLine() {
        var at = ready && ready.bootStart ? new Date(ready.bootStart) : null;
        if (!at || isNaN(at.getTime())) return tr('This TV has not started TV-Store by itself yet.');
        function two(n) { return (n < 10 ? '0' : '') + n; }
        return tr('This TV last started TV-Store by itself on {0} at {1}.', at.getFullYear() + '-' + two(at.getMonth() + 1) + '-' + two(at.getDate()), two(at.getHours()) + ':' + two(at.getMinutes()));
    }
    // Which apps are updated by themselves: a line right under "Update apps automatically", the one
    // switch there is, that says which and opens the list on a page of its own (the list is every
    // app from the catalog that is on this TV, so it has no place between the switches). There:
    // All, None, and a switch per app. All is every app, also one that is installed later
    // (autoUpdateChosen off). Anything else is the apps that are switched on and no other
    // (autoUpdateChosen on, autoUpdateOnly their keys), so an app that comes later waits.
    function autoList() { return catalogApps.filter(function (x) { return !isSelf(x) && state(x).installed; }); }
    function autoPicked(list) { return list.filter(autoChosen).length; }
    function autoSays(list) {
        var n = autoPicked(list), m = list.length;
        if (!settings.autoUpdateChosen) return m ? tr(m === 1 ? 'All apps on this TV, and the ones you install later.' : 'All {0} apps on this TV, and the ones you install later.', m) : tr('All apps, also the ones you install later.');
        if (!m) return tr('No app from the catalog is on this TV yet; one you install stays off until you switch it on here.');
        if (!n) return tr(m === 1 ? 'None of the {0} app on this TV, so nothing is updated by itself.' : 'None of the {0} apps on this TV, so nothing is updated by itself.', m);
        return tr(m === 1 ? '{0} of the {1} app on this TV. An app you install later stays off until you switch it on here.' : '{0} of the {1} apps on this TV. An app you install later stays off until you switch it on here.', n, m);
    }
    function autoRows() {
        if (!settings.autoUpdateApps) return '';
        return '<div class="opt f" tabindex="0" data-k="autoappsopen" data-act="autoappsopen"><div class="ot"><div class="ont">' + tt("Choose the apps") + '</div><div class="oh">'
            + esc(autoSays(autoList())) + '</div></div>' + CHEV + '</div>';
    }
    function autoAppsHtml() {
        var list = autoList(), n = autoPicked(list), all = !settings.autoUpdateChosen, none = !all && !n;
        var h = '<div class="shd"><div style="min-width:0"><div class="nm">' + tt("Choose the apps") + '</div><div class="mt">' + tt("Updated by themselves") + '</div></div></div><div class="sbody vscroll">'
            + '<div class="btns" style="margin:12px 0 14px"><button class="btn' + (all ? ' primary' : '') + ' grow f" data-k="autoall" data-act="autoall">' + tt("All") + '</button>'
            + '<button class="btn' + (none ? ' primary' : '') + ' grow f" data-k="autonone" data-act="autonone">' + tt("None") + '</button></div>'
            + '<div class="hint" style="text-align:left;margin:0 0 16px">' + esc(autoSays(list)) + '</div>';
        if (!list.length) return h + '</div>';
        h += '<div class="opts">';
        list.forEach(function (x) {
            var st = state(x), on = autoChosen(x);
            h += '<div class="opt f" tabindex="0" data-k="opt:auto:' + esc(x.key) + '" data-opt="auto:' + esc(x.key) + '"><div class="ot"><div class="ont">' + esc(x.name) + '</div><div class="oh">'
                + esc(st.unknown ? tr(on ? 'On this TV, updated by itself.' : 'On this TV, waits under On the TV until you press Update.') : tr(on ? 'v{0} on this TV, updated by itself.' : 'v{0} on this TV, waits under On the TV until you press Update.', st.version))
                + '</div></div><span class="sw' + (on ? ' on' : '') + '"><i></i></span></div>';
        });
        return h + '</div></div>';
    }
    function autoSet(chosen, only, focus) {
        settings.autoUpdateChosen = chosen; settings.autoUpdateOnly = only;
        planDue = 0;
        saveSettings();
        renderSheet(); focusKey(focus);
    }
    function toggleAutoApp(key) {
        // From All, one app switched off leaves the others that are on this TV.
        var only = settings.autoUpdateChosen ? settings.autoUpdateOnly.slice() : autoList().map(function (x) { return x.key; });
        var i = only.indexOf(key);
        if (i >= 0) only.splice(i, 1); else only.push(key);
        autoSet(true, only, 'opt:auto:' + key);
    }
    function settingsHtml() {
        function opt(key, title, hint) {
            return '<div class="opt f" tabindex="0" data-k="opt:' + key + '" data-opt="' + key + '"><div class="ot"><div class="ont">' + tt(title) + '</div><div class="oh">' + tt(hint) + '</div></div>'
                + '<span class="sw' + (settings[key] ? ' on' : '') + '"><i></i></span></div>';
        }
        var hidden = catalogApps.length - apps.length;
        var h = '<div class="shd"><div><div class="nm">' + tt("Settings") + '</div><div class="mt">' + tt(hidden > 0 ? (hidden === 1 ? 'Remembered on this TV · {0} app hidden now' : 'Remembered on this TV · {0} apps hidden now') : 'Remembered on this TV', hidden) + '</div></div></div>'
            + '<div class="sbody vscroll"><div class="opts">' + langRow() + opt('showAdult', 'Show adult (18+) apps', 'Apps marked adult-only stay out of the store until this is on.')
            + opt('showBeta', 'Show beta versions', 'Off: only the released version of every app. On: an app whose developer has a newer test version out says so on its card, and its page lets you pick Stable or Beta. A beta installs over the app; pick Stable and install again to go back. TV-Store offers its own beta as an update.')
            + opt('showNeedsHead', 'Show apps that need a phone or PC', 'Some apps need Apps2Samsung on a phone or PC to install. Turn this off to keep them out of the store.')
            + opt('cardDesc', 'Descriptions on the cards', 'Off: a card shows an app\u2019s name and one line, and the strip at the top says what the app under the remote is. On: every card says what its app is in two lines, and fewer rows of apps fit on the screen.')
            + opt('usbInstall', 'Install apps to a USB drive (experiment)', 'Off: apps install on the TV\u2019s own storage. On: when a USB drive is plugged in, an app\u2019s page lets you pick it instead, for sets with little room left. New and only tried on some models; if a USB install does not take, the app installs on the TV\u2019s storage instead. Apps on a drive stop working while it is unplugged.') + usbCheckRow()
            + opt('verboseLog', 'Verbose logging', 'Writes much more detail to the TV-Store log. Turn it on when a bug report asks for it, and off again afterwards.')
            + plugRow() + browserRow() + relayRow() + devicesRows() + installerRow()
            + opt('autoUpdateApps', 'Update apps automatically', iplugWaits(tr('Off: updates wait under On the TV until you press Update. On: while TV-Store is open it installs the updates for the apps on this TV by itself, one after another. An app that needs a phone or PC, or a choice from you, still waits there.'))) + autoRows()
            + opt('autoUpdateSelf', 'Update TV-Store automatically', iplugWaits(tr('Off: TV-Store asks when a newer version is out, and updates when you say so. On: when TV-Store is open and a newer version is out, it installs it by itself. It closes during the install; open it again after a minute and it says whether the update landed.')))
            + opt('autoUpdateClosed', 'Update while TV-Store is closed (experiment)', iplugWaits(tr('Off: updates are only installed while TV-Store is open. On: TV-Store also looks for updates when the TV starts, without being opened, and installs them without a message. It only does something when “Update apps automatically” or “Update TV-Store automatically” is on. Whether a TV starts TV-Store by itself differs per model.') + ' ' + bootLine())) + '</div>' + browserNotice() + relayNotice() + installerNotice();
        if (confirmingAdult) h += '<div class="notice">' + tt("These apps are meant for adults only. Turn them on only if you are 18 or older.") + '</div>'
            + '<div class="btns" style="margin-top:16px"><button class="btn primary grow f" data-k="adultyes" data-act="adultyes" data-default>' + tt("I am 18 or older") + '</button><button class="btn f" data-k="adultno" data-act="adultno">' + tt("Cancel") + '</button></div>';
        var certList = (ready && ready.certificates ? ready.certificates.map(function (c) { return c.name + (c.level === 'partner' || c.level === 'public' ? ' (' + levelName(c.level) + ')' : ''); }) : (ready && ready.certNames) || []);
        var certText = !armed() ? tr('not yet') : !ready.certReady ? tr('none needed: {0} signs with its own ({1})', iplug().name, (iplug().levels || []).map(levelName).join(tr(' and '))) : ready.certCount > 1 ? tr('{0} handed over: {1}', ready.certCount, certList.join(', ')) : certList[0] ? tr('handed over: {0}', certList[0]) : tr('handed over');
        var certs = certsBlock();
        h += certs + sourcesBlock() + backupBlock() + '<div class="table kv f stop" tabindex="0" data-k="stop:info">' + (certs ? '' : '<div class="trow"><span class="k">' + tt(ready && ready.certCount > 1 ? 'Signing certificates' : 'Signing certificate') + '</span><span class="v">' + esc(certText) + '</span></div>')
            + '<div class="trow"><span class="k">' + tt("Catalog") + '</span><span class="v">' + esc(catalogNewer ? tr('{0} apps, signature checked · format version {1}, newer than this TV-Store knows: update TV-Store', catalogApps.length, catalogNewer) : tr('{0} apps, signature checked', catalogApps.length)) + '</span></div>'
            + '<div class="trow"><span class="k">TV-Store</span><span class="v">v' + VERSION + (ready && ready.node ? ' · Node ' + esc(ready.node) : '') + '</span></div>'
            + '<div class="trow"><span class="k">' + tt("This TV") + '</span><span class="v">' + esc((device ? device + ' · ' : '') + (tvTizen ? 'Tizen ' + tvTizen : tr('Tizen version not known'))) + '</span></div></div>';
        if (confirmingAdult) return h + '</div>';    // the question needs the room the QR codes take
        // The store in a browser (#101): its address, as a QR for a phone.
        if (browserOn() && ready.browser.url) h += '<div class="qrrow">' + qr(ready.browser.url, 120) + '<div><b>' + tt("Browse and install from your phone") + '</b><span>' + th('Scan, or open {0} on a computer in the same network. Install there and TV-Store installs it here, while it is open.', '<span class="mono">' + esc(ready.browser.url) + '</span>') + '</span></div></div>';
        // Your own file (#30): the upload page's address, as a QR for a phone.
        if (ownIpNow()) {
            var u = 'http://' + ownIpNow() + ':8077/upload';
            h += '<div class="qrrow">' + qr(u, 120) + '<div><b>' + tt("Install your own app") + '</b><span>' + th('Scan with your phone, or open {0} on a computer in the same network, and send a .wgt or .tpk. TV-Store then asks here whether to install it.', '<span class="mono">' + esc(u) + '</span>') + otherAddresses('/upload') + '</span></div></div>';
        }
        // The table and the QR codes take the focus too, one after another, so the way down to the
        // end of Settings always shows where the remote is.
        var stops = 0;
        return (h + logBlock()).replace(/<div class="qrrow">/g, function () { return '<div class="qrrow f stop" tabindex="0" data-k="stop:qr' + (stops++) + '">'; }) + '</div>';
    }

    // ---- actions ----------------------------------------------------------------------------------
    // The build an app's page lands on: the one on the TV, else the first, but not a build this TV
    // cannot run when another can (#47).
    function pickVariant(x) {
        var st = state(x), v = st.installed ? st.variant : 0;
        if (!fits(x.variants[v])) for (var i = 0; i < x.variants.length; i++) if (fits(x.variants[i])) { v = i; break; }
        return v;
    }
    function openApp(x, vIdx) {
        openSheet({ mode: 'app', app: x, v: vIdx != null ? vIdx : pickVariant(x), all: false });
    }

    // ---- the store in a phone or PC browser (#101) ------------------------------------------------
    // http://<TV IP>:8077/ (the service's storepage.js) shows what this screen sends it: every app the
    // Settings let through, with its state and, when it cannot be installed from there, why. Install
    // there becomes a request this screen takes in the answer to its next send and installs as if OK
    // was pressed on it, so every check and question stays here, and the TV shows it happening. Only
    // the page token lets this screen send or take: other apps on the TV reach the port too.
    var browserBusy = false, browserError = null;   // the Settings switch, as for the relay
    var storeSent = '', storeBusy = false;          // the picture the service has, as JSON
    var lastKey = 0;                                // when the remote was last pressed
    var browserTaken = {};                          // request id -> true, taken once
    var browserReq = {};                            // app key -> the request id it was installed for
    function browserOn() { return !!(ready && ready.browser && ready.browser.enabled); }
    // An app's settings (user_settings), as the TV needs them: { required, labels }.
    function settingsInfo(us) {
        var f = (us && Array.isArray(us.fields) ? us.fields : []).filter(function (x) { return x && x.key; });
        return { required: f.some(function (x) { return x.required === true; }), labels: f.map(function (x) { return String(x.label || x.key).replace(/[;(].*$/, '').trim(); }) };
    }
    // Whether the TV holds settings for this build (saved from a phone or PC, maybe all left empty).
    function settingsSaved(v) { var m = ready && ready.userSettings; return !!(m && v && v.file && m.hasOwnProperty(v.file)); }
    // What stops an install of v from the TV because of its settings, in words, or ''.
    function settingsBlock(x, v, st) {
        if (!v.settings || settingsSaved(v)) return '';
        if (st.installed) return tr('{0} is on this TV with settings typed on the phone or PC that installed it. Updating it from here would drop them.', x.name);
        if (v.settings.required) return tr('{0} needs its settings before it installs: {1}.', x.name, v.settings.labels.join(', '));
        return '';
    }
    // The address of an app on the store page, for the QR code: its form opens there.
    function settingsUrl(x) { return ready && ready.browser && ready.browser.url ? ready.browser.url + '#app=' + encodeURIComponent(x.key) : ''; }
    function appSettingsHtml(x, v, st) {
        if (!v.settings) return '';
        var block = settingsBlock(x, v, st), u = browserOn() ? settingsUrl(x) : '';
        var text = block ? block + ' ' + tr(u ? 'Scan the code, or open the address on a phone or PC, and fill them in there; TV-Store then installs it here.' : 'Turn on \u201cInstall from a browser\u201d in Settings to fill them in on a phone or PC, or install it from Apps2Samsung.')
            : settingsSaved(v) ? tr('Its settings ({0}) are saved on this TV and written into it at every install.', v.settings.labels.join(', ')) + (u ? ' ' + tr('Change them by scanning the code.') : '')
            : tr(u ? '{0} has optional settings ({1}). Install it as it is, or fill them in on a phone or PC first by scanning the code.' : '{0} has optional settings ({1}). Install it as it is, or fill them in on a phone or PC first.', x.name, v.settings.labels.join(', '));
        if (!u) return '<div class="notice' + (block ? '' : ' info') + '">' + esc(text) + '</div>';
        return '<div class="qrrow">' + qr(u, 120) + '<div><b>' + esc(tr(block ? 'Needs its settings' : 'Its settings')) + '</b><span>' + esc(text) + ' <span class="mono">' + esc(u) + '</span></span></div></div>';
    }
    // Why x cannot be installed from a browser, or '' when it can; for an app on the TV that is up to
    // date, '' as well (the page shows it as installed, without a button).
    function browserWhy(x, st, v) {
        if (isSelf(x)) return 'TV-Store updates itself from the TV, or from Apps2Samsung on a phone or PC.';
        if (!armed()) return 'TV-Store is not armed yet.';
        if (v.needsHead) return 'Needs Apps2Samsung on a phone or PC: this build ' + v.needsHead + '.';
        if (!fits(v)) return 'Needs Tizen ' + v.tizen + ' or newer; this TV runs Tizen ' + tvTizen + '.';
        if (signPlan(v).missing) return 'Needs a ' + levelName(signPlan(v).level) + ' certificate on the TV.';
        if (st.installed && !st.known) return 'Several builds match the one on the TV: pick it on the TV.';
        var from = heldElsewhere(x, v);
        if (from) return 'On the TV from ' + from + ': switching it to this source needs a yes on the TV.';
        return '';
    }
    function storeSnapshot() {
        var list = catalogApps.filter(function (x) { return !(x.adult && !settings.showAdult) && !(x.needsHead && !settings.showNeedsHead); });
        return {
            tv: { model: device, tizen: tvTizen, version: VERSION, armed: armed(), free: tvFree,
                  certs: ((ready && ready.certificates) || []).map(function (c) { return { name: certName(c), level: c.level === 'partner' || c.level === 'public' ? levelName(c.level) : '' }; }) },
            categories: CATEGORY_ORDER.map(function (c) { return { id: c, name: CATEGORY_NAMES[c], color: CATEGORY_COLORS[c] }; }),
            apps: list.map(function (x) {
                var st = state(x), vi = pickVariant(x), v = x.variants[vi], why = browserWhy(x, st, v);
                var current = st.installed && !st.update;
                return { key: x.key, url: v.url || '', file: v.file || '', name: x.name, cat: knownCategory(x.category), author: x.author || '', desc: String(x.description || '').slice(0, 300),
                         source: x.source === 'official' ? '' : x.sourceName || '', icon: x.icon || '', installed: st.installed ? st.version || '' : null,
                         update: !!st.update, latest: st.installed ? st.latest || '' : verOf(v) || '', unknown: !!(st.installed && st.unknown), variant: x.variants.length > 1 ? v.label : '',
                         adult: !!x.adult, root: !!x.root, price: v.price || '', partner: !!x.partner, can: !current && !why, why: why };
            }),
            job: job ? { key: job.app.key, name: job.app.name, update: !!job.update, step: job.step, running: !!job.running, ok: !!job.ok, error: job.error || null,
                         onTv: !!(job.error && /^(PACKAGE_ID_TAKEN|CERT_MISMATCH|SOURCE_SWITCH)$/.test(job.code || '')) } : null,
            queue: queue.map(function (x) { return x.name; })
        };
    }
    // Every tick, and right after an install starts or ends: the whole picture when it changed, else
    // only "still open". The answer brings the requests from browsers.
    function pushStore(tick) {
        if (loading || problem || !ready || !uploadToken || storeBusy || !browserOn()) return;
        // While the remote is in use the tick only says "still open": building the whole picture for
        // every app held the screen up every 3 s. It follows once the remote rests.
        var body = { token: uploadToken }, snap = null;
        if (!(tick && storeSent && Date.now() - lastKey < 3000)) {
            var now = storeSnapshot(); snap = JSON.stringify(now);
            if (snap !== storeSent) body.state = now;
        }
        storeBusy = true;
        xhr('POST', '/store/state', body, function (err, res) {
            storeBusy = false;
            if (err) { if (/only the TV-Store screen/.test(err.message)) withUploadToken(function () {}); return; }
            if (!res || !res.ok) return;
            if (body.state) storeSent = snap;
            if (res.want) storeSent = '';
            // Settings saved from a browser: the app's page on the TV says so, and installs with them.
            if (res.userSettings && ready && JSON.stringify(res.userSettings) !== JSON.stringify(ready.userSettings || {})) {
                ready.userSettings = res.userSettings; storeSent = '';
                if (sheet && sheet.mode === 'app') renderSheet();
            }
            (res.requests || []).forEach(takeRequest);
        }, null, 5000);
    }
    function ackRequest(id, status, message) { if (id) xhr('POST', '/store/ack', { token: uploadToken, id: id, status: status, message: message || '' }, function () {}, null, 5000); }
    function ackBrowser(x, status, message) { var id = x && browserReq[x.key]; if (!id) return; delete browserReq[x.key]; ackRequest(id, status, message); }
    // The updates Update all installs: known builds, none that needs a phone or PC, not TV-Store itself.
    function updatable() { return updates().filter(function (x) { var st = state(x), v = x.variants[st.variant]; return st.known && !v.needsHead && !isSelf(x) && !signPlan(v).missing && !settingsBlock(x, v, st); }); }
    // While something installs (an update that started by itself runs without a sheet, #154), what
    // is asked for is lined up behind it, and the app that is installing is not installed twice.
    function installing(x) { return !!(job && job.running && job.app === x); }
    function updateAll() {
        var list = updatable().filter(function (x) { return queue.indexOf(x) < 0 && !installing(x); });
        if (job && job.running) { queue = queue.concat(list); if (list.length) toast(list.length === 1 ? tr('{0} is installed after {1}.', list[0].name, job.app.name) : tr('{0} updates are installed after {1}.', list.length, job.app.name)); return; }
        queue = list;
        if (queue.length) { var first = queue.shift(); startInstall(first, state(first).variant); }
    }
    function updateOne(x) {
        if (!x) return;
        if (!(job && job.running)) return startInstall(x, state(x).variant);
        if (installing(x)) return toast(tr('{0} is being installed right now.', x.name));
        if (queue.indexOf(x) < 0) queue.push(x);
        toast(tr('{0} is installed after {1}.', x.name, job.app.name));
    }
    function takeRequest(r) {
        if (!r || !r.id || browserTaken[r.id]) return;
        browserTaken[r.id] = true;
        if (r.all) {
            var list = updatable().filter(function (x) { return queue.indexOf(x) < 0 && !(job && job.running && job.app === x); });
            if (!list.length) return ackRequest(r.id, 'failed', 'No updates to install.');
            ackRequest(r.id, 'taken');
            toast(tr(list.length === 1 ? 'Update all, asked for from {0}: {1} update' : 'Update all, asked for from {0}: {1} updates', r.from, list.length));
            if (job && job.running) queue = queue.concat(list); else { queue = list; var first = queue.shift(); startInstall(first, pickVariant(first)); }
            pushStore();
            return;
        }
        var x = byKey(r.key);
        if (!x) return ackRequest(r.id, 'failed', 'Not in the store on the TV.');
        var st = state(x), why = browserWhy(x, st, x.variants[pickVariant(x)]);
        if (why || (st.installed && !st.update && !r.again)) return ackRequest(r.id, 'failed', why || 'It is on the TV already.');
        if (queue.indexOf(x) >= 0 || (job && job.running && job.app === x)) return ackRequest(r.id, 'taken');
        ackRequest(r.id, 'taken');
        browserReq[x.key] = r.id;
        toast(tr(st.installed ? 'Updating {0}, asked for from {1}' : 'Installing {0}, asked for from {1}', x.name, r.from));
        if (job && job.running) queue.push(x); else startInstall(x, pickVariant(x));
        pushStore();
    }
    // ---- updates that install by themselves (#154) ---------------------------------------------------
    // Two switches in Settings, both off until the user turns them on. "Update apps automatically":
    // what Update all would install is installed without anybody pressing it, one app after another,
    // without a sheet; a line at the bottom of the screen says what happened. "Update TV-Store
    // automatically": TV-Store's own update, the #41 way, with its sheet, because TV-Store closes
    // during it. That one goes first: it ends everything else, and the apps follow when TV-Store is
    // open again.
    // Only while TV-Store is open: nothing of it runs when it is closed. The 3 s tick looks, once the
    // store is complete (the catalog and every source are in), and starts something only when the
    // screen is free: no sheet open, nothing installing, nobody typing. Not while the TV's own list
    // is being read either: the TV's developer connection takes one client at a time.
    // A version is tried by itself once per start of TV-Store, and AUTO_TRIES times in all, written
    // down when it starts: one that fails for good (another certificate, say) would fail again at
    // every tick and every start, while one that failed because the download broke off deserves
    // another go next time. A version that was installed is not tried again at all: an app whose
    // package says an older version than the catalog does still has "an update" afterwards, which
    // would install it again without end. TV-Store's own is tried once: it may not live to see how
    // its update ends. What did not land waits under On the TV, where Update still works and shows
    // why, until the catalog has a newer version.
    var AUTO_TRIED_KEY = 'a2s.tvstore.autotried', AUTO_TRIES = 3;
    var autoTried = (function () { try { var t = JSON.parse(window.localStorage.getItem(AUTO_TRIED_KEY)); return t && typeof t === 'object' && !Array.isArray(t) ? t : {}; } catch (e) { return {}; } })();   // app key -> { v: version, n: times tried by itself }
    var autoNow = {};             // app key -> the version tried since TV-Store started
    var AUTO_SELF_REST = 30000;   // TV-Store's own update waits until the remote has rested this long, or was never touched
    var storeComplete = false;    // the catalog and the sources are in: only then is it known what has an update
    function autoRecord(x, version) { var r = autoTried.hasOwnProperty(x.key) ? autoTried[x.key] : null; return r && typeof r === 'object' && r.v === (version || '') && r.n > 0 ? r : null; }
    function autoSave() { try { window.localStorage.setItem(AUTO_TRIED_KEY, JSON.stringify(autoTried)); } catch (e) {} }
    // times: how many tries this one counts for (all of them for TV-Store's own).
    function autoMark(x, version, times) {
        var r = autoRecord(x, version), n = (r ? r.n : 0) + (times || 1);
        // What is not on the TV any more, or not in the catalog, need not be remembered.
        Object.keys(autoTried).forEach(function (k) { var a = byKey(k); if (!a || !state(a).installed) delete autoTried[k]; });
        autoTried[x.key] = { v: version || '', n: Math.min(n, AUTO_TRIES) };
        autoNow[x.key] = version || '';
        autoSave();
    }
    function autoDone(x, version) { autoTried[x.key] = { v: version || '', n: AUTO_TRIES }; autoSave(); }
    function autoWaits(x, st) {
        var v = st.latest || '', r = autoRecord(x, v);
        return (autoNow.hasOwnProperty(x.key) && autoNow[x.key] === v) || !!(r && r.n >= AUTO_TRIES);
    }
    // The apps that may be updated by themselves. Unless it is all of them (Choose the apps in
    // Settings) that is the list from there and nothing else, so an app that is installed later waits until it is
    // switched on there. It holds for the screen's own round and for the plan the service gets
    // (the service installs nothing that is not in the plan). TV-Store itself has its own switch.
    function autoChosen(x) { return !settings.autoUpdateChosen || settings.autoUpdateOnly.indexOf(x.key) >= 0; }
    function autoUpdate() {
        if (iplugAsks()) return;   // the installer asks on the TV per install: nothing goes by itself
        if (!settings.autoUpdateApps && !settings.autoUpdateSelf) return;
        if (!storeComplete || loading || problem || reviving || !armed() || sheet || (job && job.running) || queue.length || catalogChanged || document.hidden || typing() || tvAppsAsking) return;
        // First what the service did while TV-Store was closed (#157): an app it updated is not installed again.
        if (!autoHeard || (svcAuto && (svcAuto.running || (svcAuto.landed && svcAuto.landed.length)))) return;
        var me = self();
        if (settings.autoUpdateSelf && me && selfCan(me)) {
            var ms = state(me), mv = ms.installed ? me.variants[ms.variant] : null;
            if (mv && ms.update && ms.known && !mv.needsHead && fits(mv) && !signPlan(mv).missing && !settingsBlock(me, mv, ms) && !autoWaits(me, ms)) {
                if (lastKey && Date.now() - lastKey < AUTO_SELF_REST) return;   // the apps wait too: TV-Store's own goes first
                autoMark(me, ms.latest, AUTO_TRIES);
                startInstall(me, ms.variant, { auto: true });   // its sheet says that it started by itself
                return;
            }
        }
        if (!settings.autoUpdateApps) return;
        var next = updatable().filter(function (x) { var st = state(x); return autoChosen(x) && fits(x.variants[st.variant]) && !autoWaits(x, st); })[0];
        if (next) { var ns = state(next); autoMark(next, ns.latest); startInstall(next, ns.variant, { auto: true, quiet: true }); }
    }

    // ---- updates while TV-Store is closed (#157) ---------------------------------------------------
    // Started without this screen, the service does a round of its own. It cannot tell which build
    // of an app is on the TV (that takes the file TV-Store installed, the pins and the platform),
    // so the screen hands it a plan: every app it would update by itself, with the build that is on
    // the TV and the version it has. The service installs the same build when the catalog has a
    // newer one, and nothing else. The plan is built once a minute at most (it asks for the state
    // of every app), right away after a switch in Settings, and sent only when it changed.
    // What the service installed meanwhile comes back in the tick (`landed`): the screen writes
    // down what it would have after an install of its own, says so once, and tells the service.
    var svcAuto = null;           // the service's side, from the tick: { running, landed, last }
    var planDue = 0, planSent = '', planBusy = false, landedBusy = false;
    var autoHeard = false;        // the tick has heard from the service: what it says about its own updates is in
    function autoPlan() {
        var items = [];
        catalogApps.forEach(function (x) {
            var st = state(x);
            if (!st.installed || !st.known || st.unknown) return;
            var v = x.variants[st.variant], me = isSelf(x);
            if (v.upload || v.needsHead || !fits(v) || signPlan(v).missing || settingsBlock(x, v, st) || (me ? !(selfCan(x) && selfSwitch()) : !autoChosen(x))) return;
            items.push({ key: x.key, name: x.name, file: v.file, source: x.source || 'official', packageId: tvPkg(v), appId: tvAppId(v) || '', have: st.version || '', web: !!v.webVersion, certLevel: certChoiceOf(v), self: me });
        });
        return { settings: { apps: !!settings.autoUpdateApps, self: !!settings.autoUpdateSelf, closed: !!settings.autoUpdateClosed }, tizen: tvTizen, tvApps: tvNames, items: items };
    }
    function sendPlan() {
        if (planBusy || !storeComplete || loading || problem || !armed() || !uploadToken || (job && job.running) || catalogChanged || Date.now() < planDue) return;
        if (svcAuto && (svcAuto.running || (svcAuto.landed && svcAuto.landed.length))) return;   // first what the service did
        if (lastKey && Date.now() - lastKey < 3000) return;   // not while the remote is in use
        planDue = Date.now() + 60000;
        var plan = autoPlan(), text = JSON.stringify(plan);
        if (text === planSent) return;
        plan.token = uploadToken; planBusy = true;
        xhr('POST', '/auto/plan', plan, function (err, res) { planBusy = false; if (!err && res && res.ok) planSent = text; }, null, 5000);
    }
    function takeAuto(a) {
        svcAuto = a && typeof a === 'object' ? a : null;
        autoHeard = true;
        var list = svcAuto && Array.isArray(svcAuto.landed) ? svcAuto.landed : [];
        if (!list.length || landedBusy || !storeComplete || !uploadToken) return;
        var web = false;
        list.forEach(function (l) {
            var x = l && byKey(l.key);
            if (!x) return;
            if (l.packageId && l.file) installedFile[l.packageId] = l.file;
            if (l.packageId) installedApp[l.packageId] = l.key;
            if (l.web && l.packageId) { installedWeb[l.packageId] = { key: l.key, file: l.file, web: l.web }; web = true; }
            autoDone(x, l.version);
        });
        try { window.localStorage.setItem(VARIANTS_KEY, JSON.stringify(installedFile)); } catch (e) {}
        try { window.localStorage.setItem(APPS_KEY, JSON.stringify(installedApp)); } catch (e) {}
        if (web) saveWeb(); else handPage();
        claims = null; planDue = 0;
        var last = list[list.length - 1];
        toast(list.length === 1 ? tr('{0} was updated to v{1} while TV-Store was closed.', last.name || tr('An app'), last.version) : tr('{0} apps were updated while TV-Store was closed.', list.length));
        // The versions on the TV were read before the service was done: read them again.
        readInstalled(function (map) {
            if (map && Object.keys(map).length) setInstalled(map);
            if (sheet) return;
            var at = document.activeElement && document.activeElement !== searchEl ? document.activeElement.getAttribute('data-k') : null;
            renderPage(); if (at) focusKey(at) || focusFirst();
        });
        landedBusy = true;
        xhr('POST', '/auto/seen', { token: uploadToken }, function (err, res) { landedBusy = false; if (!err && res && res.ok && svcAuto) svcAuto.landed = []; }, null, 5000);
    }

    var toastTimer = null;
    function toast(text) {
        var t = $('toast');
        if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
        t.textContent = text; t.className = 'toast on';
        clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.className = 'toast'; }, 7000);
    }
    function browserRow() {
        if (!ready || !ready.browser) return '';
        var b = ready.browser;
        var hint = b.enabled ? tr('On: open {0} on a phone or PC in your network to browse and install. Installs run here while TV-Store is open, as if OK was pressed.', b.url || tr('this TV\u2019s address on port 8077'))
            : tr('Lets a phone or PC in your network browse the store and press Install; TV-Store then installs it here.');
        return '<div class="opt f" tabindex="0" data-k="opt:browser" data-opt="browser"><div class="ot"><div class="ont">' + tt("Install from a browser") + '</div><div class="oh">' + esc(hint) + '</div></div>'
            + '<span class="sw' + (b.enabled ? ' on' : '') + '"><i></i></span></div>';
    }
    function browserNotice() { return browserError ? '<div class="notice bad">' + esc(tr('Could not change installing from a browser: {0}', browserError)) + '</div>' : ''; }
    function toggleBrowser() {
        if (!ready || !ready.browser || browserBusy) return;
        var want = !ready.browser.enabled;
        browserBusy = true;
        xhr('POST', '/settings', { browser: { enabled: want } }, function (err, res) {
            browserBusy = false;
            if (!err && res && res.ok) { ready.browser = res.browser; browserError = null; storeSent = ''; pushStore(); }
            else browserError = err ? err.message : (res && res.error) || tr('no answer from the service');
            renderSheet(); focusKey('opt:browser');
        });
    }

    function startInstall(x, vIdx, opts) {
        if ((job && job.running) || (isSelf(x) && !selfCan(x))) return;
        var v = x.variants[vIdx], st = state(x), replace = !!(opts && opts.replace);
        // The beta (#168) when the app's page asked for it, or when this is an update of a copy
        // that runs it; the stable file otherwise. It goes to the TV as the stable file, over it.
        var bt = betaOf(v), ch = opts && opts.channel, useBeta = !!bt && (ch ? ch === 'beta' : !!(st.installed && st.known && st.variant === vIdx && st.beta));
        job = { app: x, v: v, vIdx: vIdx, update: st.installed && st.known && st.variant === vIdx, replace: replace, running: true, finished: false, ok: false, step: 0, bytes: 0, line: '', error: null, code: null, started: Date.now(), plan: signPlan(v), certificate: '', level: '',
                auto: !!(opts && opts.auto), quiet: !!(opts && opts.quiet), latest: useBeta ? bt.version : (ch === 'stable' ? v.version : st.latest) || v.version || '', beta: useBeta };
        // An update that started by itself (#154) runs without its sheet: the header says what is installing.
        if (job.quiet) { /* no sheet */ } else if (sheet) { sheet = { mode: 'job' }; renderSheet(true); } else openSheet({ mode: 'job' });
        renderHeader(); pushStore();
        var since = job.started - 2000, me = job;
        var timer = setInterval(function () { pollLog(me, since); }, 700);
        // installed: whether the TV lists the package, so the service can read a bare [118, -12] from
        // a 2018 set (no reason text) as "another certificate" (#44); replace: remove that copy first.
        var onTv = !!(v.packageId && installed.hasOwnProperty(tvPkg(v)));
        // tvApps: what the TV has, so the service can tell another app's package id from this app's
        // (#84) and install a fork beside it; replaceOther: the yes to installing over that app anyway.
        var req = v.upload ? { upload: v.upload, token: uploadToken, tizen: tvTizen, installed: onTv, replace: replace } : { url: useBeta ? bt.url : v.url, file: v.file, appId: tvAppId(v), packageId: tvPkg(v), name: x.name, tizen: tvTizen, installed: onTv, replace: replace, source: x.source || 'official', tvApps: tvNames,
            // For what a phone or PC said is under this package id: the service moves its word on to this version.
            derivedId: pkgIds[v.url] || '', version: (useBeta ? bt.version : v.version) || '' };
        // Another source's copy of an installed package (#82): only from the sheet that said so.
        if (!v.upload && opts && opts.switchSource) req.switchSource = true;
        if (!v.upload && opts && opts.replaceOther) { req.replaceOther = true; job.replaceOther = true; }
        // The USB drive picked on this app's page (#195); only for an install the person asked for here,
        // never an automatic one, which always goes to the TV's own storage.
        if (!(opts && (opts.auto || opts.quiet)) && usbTarget(x, v)) { req.installPath = usbTarget(x, v); job.toUsb = true; }
        // Sign with (#50): the choice made on the TV; the service takes the catalog's and the manifest's word otherwise.
        if (certChoiceOf(v)) req.certLevel = certChoiceOf(v);
        // What the TV says about its storage, for the log.
        req.storage = tvStorage; readStorage();
        // TV-Store's own package sent in by hand (#30) is a self-update as well, under the same switch.
        var ownPkg = (selfInfo() || {}).packageId;
        if (isSelf(x) || (v.upload && settings.selfUpdate && ownPkg && v.packageId === ownPkg)) { req.selfUpdate = true; req.fromVersion = VERSION; req.toVersion = (useBeta ? bt.version : v.version) || ''; }
        // Download, sign and install in one call; a slow set with a big package needs more than the
        // usual 3 min, and while wascmd runs (#57) the service answers nothing at all for up to 5 min.
        xhr('POST', '/install', req, function (err, res) {
            clearInterval(timer);
            pollLog(me, since, function () {
                me.running = false; me.finished = true; me.ended = Date.now();
                // TV-Store's own update: the service going away mid-install is what the update does.
                if (err && isSelf(me.app)) err = new Error(tr('The connection to the TV-Store service dropped, which is what installing TV-Store over itself does. Close TV-Store and open it again; it then says whether the update landed.'));
                if (err || !res.ok) {
                    me.error = err ? err.message : res.error; me.code = err ? null : (res.code || null);
                    // The TV answered, and the answer was no: that is "Installing on the TV" failing.
                    // The answer alone moves the steps on, so the tick would sit on that step and the
                    // cross one further, on "Ready to open".
                    if (me.step > 2) me.step = 2;
                    renderHeader(); if (sheet && sheet.mode === 'job') renderSheet(true);
                    // Started by itself (#154), without a sheet to say how it went. What was asked
                    // for meanwhile still installs: nobody asked for the update that failed.
                    if (me.quiet) {
                        toast(tr('The automatic update of {0} failed. It waits under On the TV, where Update says why.', me.app.name));
                        ackBrowser(me.app, 'failed', me.error);
                        if (sheet && (sheet.mode === 'app' || sheet.mode === 'upload')) renderSheet();
                        pushStore(); tvAppsAgain();
                        if (queue.length) setTimeout(function () { var nx = queue.shift(); startInstall(nx, pickVariant(nx)); }, 2500);
                        return;
                    }
                    // Asked for from a browser (#101): say how it went there, and that the rest did not start.
                    ackBrowser(me.app, 'failed', me.error);
                    queue.forEach(function (q) { ackBrowser(q, 'failed', 'Not started: ' + me.app.name + ' before it failed.'); });
                    queue = []; pushStore(); tvAppsAgain(); return;
                }
                var rr = res.result || {};
                me.ok = true; me.step = 4; me.certificate = rr.certificate || ''; me.level = rr.level || '';
                // Where it went on the TV: its own id, or one of its own beside another app (#84).
                var pkg = rr.packageId || v.packageId, aid = rr.appId || v.appId;
                me.appId = aid; me.renamed = rr.renamed || null;
                // Where it landed (#195): the USB drive, or the TV's own storage when the drive route did
                // not take and it fell back. Only worth a word when a drive was asked for.
                if (me.toUsb) toast(rr.installTarget !== 'usb' ? tr('{0} is on the TV\u2019s storage: the USB drive did not take it.', me.app.name) : rr.usbConfirmed ? tr('{0} is on the USB drive.', me.app.name) : rr.usbUnlisted ? tr(rr.usbOnDrive ? '{0} is installed on the USB drive, but the TV\u2019s app list does not show it. Open it from TV-Store.' : '{0} is installed, but the TV\u2019s app list does not show it. Open it from TV-Store.', me.app.name) : tr('The TV took the request for {0}, but TV-Store could not confirm it is on the USB drive. Settings, Check USB installing writes where each app is to the log.', me.app.name));
                if (rr.renamed && rr.renamed.to && v.url && !pkgIds[v.url]) pkgIds[v.url] = rr.renamed.to;
                // What a head said is under this id (told) counts for the version it saw: the same
                // file updated here keeps the word, another file there ends it. The service does the same.
                if (pkg && told.hasOwnProperty(pkg)) { if (!v.upload && told[pkg].id && told[pkg].id === pkgIds[v.url]) told[pkg] = { id: told[pkg].id, version: (useBeta ? bt.version : v.version) || '' }; else delete told[pkg]; }
                if (pkg) { installed[pkg] = v.version; claims = null; rememberVariant(v, pkg); rememberWeb(x, v, pkg); rememberApp(x, v, pkg); }
                if (pkg && ready) { ready.sourceOf = ready.sourceOf || {}; if (v.upload) delete ready.sourceOf[pkg]; else ready.sourceOf[pkg] = rr.source || x.source || 'official'; }
                if (aid) { appIds[aid] = true; dropThumb(tvIcons[aid]); }
                ackBrowser(me.app, 'done');
                // The service now remembers the profile this package took; the next sheet should say so.
                xhr('GET', '/ping', null, function (e, p) { if (!e && p && p.ok) ready = p; }, null, 5000);
                readInstalled(function (map) {
                    if (map && Object.keys(map).length) setInstalled(map);
                    // Without its sheet (#154) the page under the remote is built again: the focus stays where it was.
                    var at = me.quiet && !sheet && document.activeElement && document.activeElement !== searchEl ? document.activeElement.getAttribute('data-k') : null;
                    renderPage();
                    // The button under the remote may be gone (Update, once the app is updated): its row then.
                    if (at) focusKey(at) || (view === 'tv' && tvSel && focusKey('tv:' + tvSel.key)) || focusFirst();
                    if (sheet && sheet.mode === 'job') renderSheet(true);
                    else if (me.quiet && sheet && (sheet.mode === 'app' || sheet.mode === 'upload')) renderSheet();
                    if (me.quiet) autoDone(me.app, me.latest);
                    if (me.quiet) toast(tr('{0} was updated to v{1} automatically.', me.app.name, me.beta ? me.latest : verOf(v) || me.latest));
                    pushStore(); tvAppsAgain();
                    if (queue.length) setTimeout(function () { var nx = queue.shift(); startInstall(nx, pickVariant(nx)); }, 2500);
                });
            });
        // Longer than the service's longest wait for a drive install (was9013.js: 12 minutes while
        // the TV's installer is at work) with the download and the signing before it.
        }, null, 20 * 60 * 1000);
    }

    // The service's log tells how far an install is (index.js writes one line per stage).
    // "09:59": what is left of the wait for a USB install, while it runs. '' when there is none.
    function waitLeft(j, now) {
        if (!j || !j.running || !j.waitUntil) return '';
        var s = Math.max(0, Math.ceil((j.waitUntil - (now || Date.now())) / 1000)), m = Math.floor(s / 60), r = s % 60;
        return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
    }
    function waitLine(j) {
        var left = waitLeft(j);
        return left ? '<div class="waitrow"><span>' + tt('The TV is installing on the USB drive. Waiting for the app to show up, at most') + '</span><b class="mono">' + left + '</b></div>' : '';
    }
    function pollLog(me, since, then) {
        xhr('GET', '/logs', null, function (err, res) {
            if (!err && res && res.logs) {
                res.logs.forEach(function (l) {
                    var t = Date.parse(l.slice(0, 24)); if (t && t < since) return;
                    if (l.indexOf(' install:') < 0) return;
                    me.line = l.replace(/^\S+\s+install:\s*/, '');
                    // The wait for a USB install (was9013): the service says how long it gives the
                    // TV, and the sheet counts that down. Any later line ends it.
                    var w = /waiting for the app to show up in the TV's list, up to (\d+) s/.exec(l);
                    me.waitUntil = w && t ? t + parseInt(w[1], 10) * 1000 : 0;
                    var m = /(?:downloaded|uploaded) (\d+) bytes/.exec(l);
                    if (m) { me.bytes = parseInt(m[1], 10); me.step = Math.max(me.step, 1); }
                    // Signed means the next step has started: a failure to reach the TV after it (#90)
                    // belongs on "Installing on the TV", not on "Checking and signing".
                    if (/signed with|removing the old copy|pushing to|handing to wascmd|handing to the TV's 9013|handing to .* on this TV|handing the signed package to/.test(l)) me.step = Math.max(me.step, 2);
                    if (/(vd_appinstall|wascmd|9013|installer plugin) reply/.test(l)) me.step = Math.max(me.step, 3);
                });
                if (sheet && sheet.mode === 'job' && job === me && me.running) renderSheet();
            }
            if (then) then();
        });
    }

    // Install the waiting file (#30): with a fresh token, so a restarted service still takes it.
    function installUpload() {
        if (!upload || (job && job.running)) return;
        var x = uploadApp(upload);
        withUploadToken(function () {
            if (uploadTokenError) { renderSheet(true); return; }
            startInstall(x, 0);
        });
    }
    // A file a phone or PC sent to be installed on the USB drive at once. The service said it may
    // (the experiment is on, a drive is in, the sender is allowed). The drive is read again here:
    // without one the file gets its usual question instead of going to the TV's storage unasked.
    function autoUpload() {
        var up = upload, x = uploadApp(up);
        xhr('GET', '/storages', null, function (err, res) {
            usbDrives = !err && res && res.ok && res.usb ? res.usb : [];
            if (!upload || upload.id !== up.id || (job && job.running)) return;
            if (!settings.usbInstall || !usbDrives.length) { if (!sheet) openSheet({ mode: 'upload' }); return; }
            usbPickedFor = x.key; installTarget = usbDrives[0].path; usbWishFor = null;
            toast(tr('Installing {0} on the USB drive, sent from {1}', x.name, up.from));
            installUpload();
        }, null, 5000);
    }
    function discardUpload() {
        var id = upload && upload.id;
        xhr('POST', '/upload/discard', { id: id }, function () { if (upload && upload.id === id) upload = null; closeSheet(); });
    }

    function launch(appId) {
        try { tizen.application.launch(appId, function () {}, function (e) { flash(tr('Could not open it: {0}', e && e.message)); }); }
        catch (e) { flash(tr('Could not open it: {0}', e.message)); }
    }
    function flash(text) { var h = sheetEl.querySelector('.hint'); if (h) { h.textContent = text; h.style.color = '#FF6B5E'; } }

    // ---- Settings: Language ---------------------------------------------------------------------
    // The TV's own language is what TV-Store shows; this row picks another one, English too. OK
    // steps to the next: Same as the TV, English, then every language this TV has a file for.
    var langList = null;      // [{ code, name }] from the service, null until it answered
    function loadLangList() {
        xhr('GET', '/langs', null, function (err, res) {
            if (err || !res || !Array.isArray(res.languages)) return;
            langList = res.languages.filter(function (l) { return l && typeof l.code === 'string' && /^[a-z]{2,3}$/.test(l.code) && l.code !== 'en'; })
                .map(function (l) { return { code: l.code, name: typeof l.name === 'string' && l.name ? l.name : l.code }; });
            if (sheet && (sheet.mode === 'settings' || sheet.mode === 'language')) renderSheet();
        }, null, 8000);
    }
    function langName(code) {
        if (!code || code === 'en') return 'English';
        var l = (langList || []).filter(function (x) { return x.code === code; })[0];
        return l ? l.name : code;
    }
    function langChoices() {
        var out = ['', 'en'];
        (langList || []).forEach(function (l) { out.push(l.code); });
        if (settings.language && out.indexOf(settings.language) < 0) out.push(settings.language);
        return out;
    }
    // Same as the TV names what that comes to: the TV's language when this TV has a file for it,
    // English when not.
    function langSame() {
        var own = (langList || []).some(function (x) { return x.code === TV_LANG; }) ? TV_LANG : 'en';
        return langList ? tr('Same as the TV ({0})', langName(own)) : tr('Same as the TV');
    }
    function langRow() {
        return '<div class="opt f" tabindex="0" data-k="langopen" data-act="langopen"><div class="ot"><div class="ont">' + tt('Language') + '</div><div class="oh">'
            + tt('TV-Store shows the language of the TV\u2019s menus when it has been translated. Pick another one here, or English.') + '</div></div>'
            + badge('b-mute', settings.language ? langName(settings.language) : langSame()) + CHEV + '</div>';
    }
    // The page behind that row: every choice on a line of its own, the one in use marked. With
    // three choices OK on the row stepped through them; with every language that is added that
    // would be one more press to get back to where you were.
    function langHtml() {
        var h = '<div class="shd"><div style="min-width:0"><div class="nm">' + tt('Language') + '</div><div class="mt">' + tt('What TV-Store is shown in') + '</div></div></div><div class="sbody vscroll"><div class="opts">';
        langChoices().forEach(function (code) {
            var on = (settings.language || '') === code;
            h += '<div class="opt f' + (on ? ' picked' : '') + '" tabindex="0" data-k="lang:' + esc(code) + '" data-lang="' + esc(code) + '"><span class="radio' + (on ? ' on' : '') + '"></span><div class="ot"><div class="ont">'
                + esc(code ? langName(code) : langSame()) + '</div></div></div>';
        });
        return h + '</div><div class="hint" style="text-align:left;margin:16px 0 0">' + tt('RETURN goes back.') + '</div></div>';
    }
    function pickLang(pick) {
        if (langChoices().indexOf(pick) < 0) return;
        var again = function () { if (sheet && sheet.mode === 'language') { renderSheet(); focusKey('lang:' + pick); } };
        settings.language = pick; LANG_PICK = pick;
        saveSettings();
        var code = pick ? langCode(pick) : TV_LANG;
        if (code !== LANG) {
            LANG = code; TEXTS = {}; LANG_STAMP = '';
            try { window.localStorage.removeItem(LANG_KEY); } catch (e) {}
            showLang();
            loadLang(again);
        }
        again();
    }

    function toggle(key) {
        if (key === 'relay') { toggleRelay(); return; }
        if (key.indexOf('allow:') === 0) { toggleAllow(key.slice(6)); return; }
        if (key.indexOf('auto:') === 0) { toggleAutoApp(key.slice(5)); return; }
        if (key === 'installer') { toggleInstaller(); return; }
        if (key === 'browser') { toggleBrowser(); return; }
        if (key === 'showAdult' && !settings.showAdult) { confirmingAdult = true; renderSheet(true); return; }
        setSetting(key, !settings[key]);
    }
    function setSetting(key, value) {
        settings[key] = value;
        if (key === 'autoUpdateSelf') settings.selfUpdate = false;
        planDue = 0;
        saveSettings(); confirmingAdult = false;
        if (key === 'verboseLog') syncVerbose();
        if (key === 'usbInstall') syncUsb();
        apps = visible(catalogApps);
        renderPage(); renderSheet(); focusKey('opt:' + key);
    }

    function activate(el) {
        if (!el) return;
        if (el === searchEl) { startTyping(); return; }
        var id = el.id, act = el.getAttribute('data-act'), k;
        if (id === 'tabInstall') { view = 'install'; renderPage(); focusFirst(); return; }
        if (id === 'tabTv') { view = 'tv'; renderPage(); focusFirst(); loadTvApps(); return; }
        if (id === 'gear') {
            openSheet({ mode: 'settings' });
            loadLangList();
            // The TV's id for the certificates' device lists arrives after the first ping (the service
            // reads it from sdbd): ask again, so Settings says whether each certificate covers this TV.
            if (ready && !ready.duid) xhr('GET', '/ping', null, function (err, res) { if (!err && res && res.duid && ready) { ready.duid = res.duid; if (sheet && sheet.mode === 'settings') renderSheet(); } }, null, 5000);
            return;
        }
        if ((k = el.getAttribute('data-chip'))) {
            // Where one category was opened from, a row's "Show all" or a chip, and where the rows
            // stood: RETURN goes back there (#126). It went to the first card of the first row.
            if (k === 'all') chipFrom = null;
            else if (chip === 'all' && !query) chipFrom = { key: el.getAttribute('data-k'), at: rowsPlace() };
            chip = k; renderPage(); focusKey('chip:' + k) || focusFirst(); return;
        }
        if ((k = el.getAttribute('data-lang')) !== null && sheet && sheet.mode === 'language') { pickLang(k); return; }
        if ((k = el.getAttribute('data-opt'))) { toggle(k); return; }
        if ((k = el.getAttribute('data-certrow'))) { selectCert(k); return; }
        if ((k = el.getAttribute('data-srcrow'))) { selectSource(k); return; }
        if ((k = el.getAttribute('data-plugrow'))) { selectPlug(k); return; }
        if ((k = el.getAttribute('data-src'))) { srcFilter = k; chip = 'all'; apps = visible(catalogApps); renderPage(); focusKey('src:' + k) || focusFirst(); return; }
        if ((k = el.getAttribute('data-store'))) { installTarget = k; usbWishFor = null; renderSheet(); focusKey('store:' + k); return; }
        if ((k = el.getAttribute('data-var'))) { sheet.v = parseInt(k, 10); delete sheet.beta; renderSheet(); return; }
        if ((k = el.getAttribute('data-ch'))) { sheet.beta = k === 'beta'; renderSheet(); focusKey('ch:' + k); return; }
        if ((k = el.getAttribute('data-cert'))) { chooseCert(sheet.mode === 'upload' ? uploadApp(upload).variants[0] : sheet.app.variants[sheet.v], k); renderSheet(); focusKey('cert:' + k); return; }
        if ((k = el.getAttribute('data-gone'))) { var g = goneByKey(k); if (g) openSheet({ mode: 'gone', entry: g }); return; }
        if (el.getAttribute('data-tvapp')) { move('right'); return; }   // an app that is not in the catalog has no sheet: on to its panel
        if ((k = el.getAttribute('data-app'))) { var x = byKey(k), vi = el.getAttribute('data-vi'); if (x) openApp(x, vi != null ? parseInt(vi, 10) : null); return; }
        switch (act) {
            case 'upinstall': if (!el.disabled) installUpload(); return;
            case 'updiscard': discardUpload(); return;
            case 'author': var by = sheet.app.author; closeSheet(function () { searchFor(by); }); return;
            case 'pin': togglePin(sheet.app, sheet.v); renderPage(); renderSheet(); focusKey('pin'); return;
            case 'retry': location.reload(); return;
            case 'selflater': answerPop(); return;
            case 'selfnow':
                // Read again: the catalog may have been built anew since the question was put.
                var pn = popup ? selfNews() : null;
                closePop();
                // An app's own update may have started behind the question (it runs without a sheet):
                // that one first, and the question comes back when it is done.
                if (job && job.running) { selfAsked = ''; toast(tr('{0} is being installed. TV-Store asks again when that is done.', job.app.name)); focusKey(popReturn) || focusFirst(); return; }
                if (pn && pn.here) startInstall(pn.app, pn.vIdx);
                return;
            case 'allvars': sheet.all = true; renderSheet(); focusKey('var:' + sheet.v); return;
            case 'install': if (!el.disabled) startInstall(sheet.app, sheet.v, { switchSource: !!heldElsewhere(sheet.app, sheet.app.variants[sheet.v]), channel: betaOf(sheet.app.variants[sheet.v]) ? (sheet.beta ? 'beta' : 'stable') : '' }); return;
            case 'open': var s = state(sheet.app); launch(tvAppId(sheet.app.variants[s.variant])); return;
            case 'openjob': launch(job.appId || job.v.appId); return;
            case 'close': closeSheet(); return;
            case 'retryjob': startInstall(job.app, job.vIdx, { switchSource: !!heldElsewhere(job.app, job.v) }); return;
            case 'replacejob': startInstall(job.app, job.vIdx, { replace: true, switchSource: !!heldElsewhere(job.app, job.v) }); return;
            case 'replaceother': startInstall(job.app, job.vIdx, { replaceOther: true, switchSource: !!heldElsewhere(job.app, job.v) }); return;
            case 'adultyes': setSetting('showAdult', true); return;
            case 'adultno': confirmingAdult = false; renderSheet(); focusKey('opt:showAdult'); return;
            case 'certdefault': certAction('/cert/default', function (id) { renderSheet(); focusKey('certrow:' + id); }); return;
            case 'certremove': certConfirm = true; renderSheet(); focusKey('certremoveno'); return;
            case 'certremoveno': certConfirm = false; renderSheet(); focusKey('certremove'); return;
            case 'srcyes': answerOffer(true); return;
            case 'movedadd': var mu = el.getAttribute('data-url'), mf = el.getAttribute('data-fp'), mn = el.getAttribute('data-name');
                if (sheet) closeSheet(function () { renderPage(); addMoved(mu, mf, mn); }); else addMoved(mu, mf, mn); return;
            case 'movedlater': movedSeen.push(el.getAttribute('data-url')); try { window.localStorage.setItem(MOVED_SEEN_KEY, JSON.stringify(movedSeen)); } catch (e) {} handPage(); renderPage(); focusFirst(); return;
            case 'srcno': answerOffer(false); return;
            case 'srctoggle': var cur = null; ((ready && ready.sources) || []).forEach(function (t) { if (t.repositoryId === srcSel) cur = t; });
                sourceAction('/sources/enable', { enabled: !!(cur && cur.enabled === false) }, function (id) { renderSheet(); focusKey('srcrow:' + id); }); return;
            case 'srcremove': srcConfirm = true; renderSheet(); focusKey('srcremoveno'); return;
            case 'srcremoveno': srcConfirm = false; renderSheet(); focusKey('srcremove'); return;
            case 'srcremoveyes': sourceAction('/sources/remove', {}, function () { srcSel = null; renderSheet(); focus(focusables()[0]); }); return;
            case 'certremoveyes': certAction('/cert/remove', function () { certSel = null; renderSheet(); focus(focusables()[0]); }); return;
            case 'tvupd': updateOne(tvSel); return;
            case 'tvsheet': openApp(tvSel); return;
            case 'gonesheet': if (tvSel && tvSel.gone) openSheet({ mode: 'gone', entry: tvSel }); return;
            case 'goneopen': var ge = sheet && sheet.mode === 'gone' ? sheet.entry : tvSel; if (ge && ge.appId) launch(ge.appId); return;
            case 'tvopen': launch(tvAppId(tvSel.variants[state(tvSel).variant])); return;
            case 'tvpin': togglePin(tvSel, state(tvSel).variant); renderPage(); focusKey('tvpin'); return;
            case 'tvremove': askRemove(); return;
            case 'removeyes': doRemove(); return;
            case 'removeagain': (function (t) { closeSheet(function () { renderPage(); openApp(t.app, t.v); }); })(sheet.target); return;
            case 'tvappopen': if (tvSel && tvSel.other && tvSel.appId) launch(tvSel.appId); return;
            case 'vetro': launch(VETRO_APP); return;
            case 'updall': updateAll(); return;
            case 'backupopen': openBackup(); return;
            case 'usbcheck': runUsbCheck(); return;
            case 'autoappsopen': sheet = { mode: 'autoapps' }; renderSheet(true); return;
            case 'langopen': sheet = { mode: 'language' }; renderSheet(true); focusKey('lang:' + (settings.language || '')); return;
            case 'plugopen': sheet = { mode: 'plugins' }; plugSel = null; plugAsk = null; plugError = null; renderSheet(true); loadPlugins(true, function () { if (sheet && sheet.mode === 'plugins' && !plugBusy && !plugAsk) { var at = document.activeElement && document.activeElement.getAttribute('data-k'); renderSheet(); focusKey(at); } }); return;
            case 'plugtoggle': plugToggle(); return;
            case 'plugremove': if (plugSel) plugAction('/plugins/remove', { id: plugSel }, null); return;
            case 'plugaskyes': if (plugAsk === IPLUG_KEY) return iplugSwitch(true); if (plugAsk) plugAction('/plugins/enable', { id: plugAsk, enabled: true }, 'plugtoggle'); return;
            case 'plugaskno': var pa = plugAsk; plugAsk = null; renderSheet(); focusKey('plugtoggle') || focusKey('plugrow:' + pa); return;
            case 'plugyes': answerPlugOffer(true); return;
            case 'plugno': answerPlugOffer(false); return;
            case 'plugview': plugEnter(); return;
            case 'autoall': autoSet(false, [], 'autoall'); return;
            case 'autonone': autoSet(true, [], 'autonone'); return;
            case 'backupnew': endBackupOffer(); openBackup(); return;
            case 'backupclose': backupToSettings(); return;
            case 'restoreyes': if (!el.disabled) answerRestore(true); return;
            case 'restoreno': if (!el.disabled) answerRestore(false); return;
            case 'restoredone': location.reload(); return;
        }
    }

    // ---- focus and spatial navigation -------------------------------------------------------------
    function scope() { return popup ? popEl : sheet ? sheetEl : appEl; }
    function focusables() {
        var list = Array.prototype.slice.call(scope().querySelectorAll('.f'));
        return list.filter(function (el) { return !el.disabled && el.offsetParent !== null; });
    }
    function focusKey(k) {
        if (!k) return false;
        var el = scope().querySelector('[data-k="' + k.replace(/"/g, '\\"') + '"]');
        if (!el && !sheet && k === 'search') el = searchEl;
        if (!el) { var ids = { tabInstall: 1, tabTv: 1, gear: 1 }; if (!sheet && ids[k]) el = $(k); }
        if (!el || el.disabled) return false;
        focus(el); return true;
    }
    function focusFirst() {
        var el = pageEl.querySelector('.card.f') || pageEl.querySelector('.lrow.f') || pageEl.querySelector('.btn.f') || pageEl.querySelector('.chip.f') || $('tabTv');
        focus(el);
    }
    // Settings shows three codes under each other (the store, the upload page, the log). A phone
    // takes whichever it sees first, so the log's code often opened the upload page. With the remote
    // on one of them, the others fade until it moves on: only one can be scanned.
    function qrOnly(el) {
        var rows;
        try { rows = document.querySelectorAll('.qrrow.stop'); } catch (e) { return; }
        var on = !!(el && el.className && / ?qrrow /.test(' ' + el.className + ' '));
        for (var i = 0; i < rows.length; i++) {
            var c = String(rows[i].className || '').replace(/ ?\bqrdim\b/g, '');
            rows[i].className = on && rows[i] !== el ? c + ' qrdim' : c;
        }
    }
    function focus(el) {
        if (!el) return;
        // Behind the question about TV-Store's own version nothing takes the focus; what asked for
        // it gets it when the question is answered.
        if (popup && !closest(el, 'pop')) { if (el.getAttribute && el.getAttribute('data-k')) popReturn = el.getAttribute('data-k'); return; }
        focusOnly(el);
        reveal(el);
        qrOnly(el);
        if (el.getAttribute && el.getAttribute('data-app') && view === 'install' && !sheet) {
            var x = byKey(el.getAttribute('data-app'));
            if (x && (x !== hover || hoverHub)) { hover = x; hoverHub = null; showSel(selCard(x)); }
        }
        if (el.getAttribute && view === 'install' && !sheet && chip === 'all' && !query) {
            var hk = el.getAttribute('data-k') || '', hub = hk === 'card:vetro' ? 'vetro' : hk.indexOf('hub:') === 0 ? hk.slice(4) : '';
            if (hub && hub !== hoverHub) { hoverHub = hub; showSel(hubSel(hub)); }
        }
        if (el.getAttribute && el.getAttribute('data-app') && view === 'tv' && !sheet) {
            var y = byKey(el.getAttribute('data-app'));
            if (y && y !== tvSel) { tvSel = y; tvSelAuto = false; showPanel(tvPanel(y)); }
        }
        if (el.getAttribute && el.getAttribute('data-gone') && view === 'tv' && !sheet) {
            var gk = el.getAttribute('data-gone');
            if (!tvSel || tvSel.key !== gk) { var gs = tvRowOf(tvGoneNow, gk); if (gs) { tvSel = gs; tvSelAuto = false; showPanel(tvPanel(gs)); } }
        }
        if (el.getAttribute && el.getAttribute('data-tvapp') && view === 'tv' && !sheet) {
            var ok = el.getAttribute('data-tvapp');
            if (!tvSel || tvSel.key !== ok) { var os = tvRowOf(tvOtherNow, ok); if (os) { tvSel = os; tvSelAuto = false; showPanel(tvPanel(os)); } }
        }
    }
    // Give the element the focus without the browser scrolling to it: a TV browser brings a focused
    // element that is cut off to the middle of its row, so the seventh card of a row moved the row
    // three and a half cards instead of one, and reveal() below then found nothing left to do
    // (#126). preventScroll asks for that; browsers that do not know it (Tizen 5 and older) get
    // every scroll offset above the element put back.
    function focusOnly(el) {
        var boxes = [], n;
        for (n = el.parentNode; n && n.nodeType === 1; n = n.parentNode) boxes.push([n, n.scrollLeft, n.scrollTop]);
        try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
        boxes.forEach(function (b) {
            if (b[0].scrollLeft !== b[1]) b[0].scrollLeft = b[1];
            if (b[0].scrollTop !== b[2]) b[0].scrollTop = b[2];
        });
    }
    // Whether a row shows this element: a card scrolled out of its row is still in the page, at a
    // place left or right of what the row shows.
    function inRow(el) {
        var strip = closest(el, 'strip');
        if (!strip) return true;
        var sr = strip.getBoundingClientRect(), r = el.getBoundingClientRect(), mid = (r.left + r.right) / 2;
        return mid > sr.left && mid < sr.right;
    }
    // Left and right inside a row of cards, and around its "Show all" (#126). A row is a line: the
    // next card is the next one in it, shown or not. At its last card, right goes to the row's
    // "Show all" when it has one, and from there right goes nowhere and left goes back to the last
    // card the row shows. Left at its first card goes nowhere either: it went to whatever stood
    // nearest, a category chip or another row. Returns the element to focus, null to stay, undefined
    // when the element is not in a row (the grid of one category and everything else go by position).
    function rowStep(cur, dir) {
        var sect = closest(cur, 'sect');
        if (!sect || sect.classList.contains('grid')) return undefined;
        var cards = Array.prototype.slice.call(sect.querySelectorAll('.strip .card.f')), link = sect.querySelector('.shead .link.f');
        if (cur === link) {
            if (dir === 'right') return null;
            var shown = cards.filter(inRow);
            return shown.length ? shown[shown.length - 1] : null;
        }
        var i = cards.indexOf(cur);
        if (i < 0) return undefined;
        if (dir === 'left') return i > 0 ? cards[i - 1] : null;
        return i < cards.length - 1 ? cards[i + 1] : (link || null);
    }
    // Up from the last card a row shows goes to that row's "Show all", which stands right above it,
    // and down from "Show all" goes back to that card (#126). By distance it was a close call with
    // the card in the row above: the first row has none, so it worked there, and on a TV that draws
    // the link a few pixels differently it worked in no other row.
    function rowTurn(cur, dir) {
        var sect = closest(cur, 'sect'), link = sect && !sect.classList.contains('grid') ? sect.querySelector('.shead .link.f') : null;
        if (!link) return null;
        var shown = Array.prototype.slice.call(sect.querySelectorAll('.strip .card.f')).filter(inRow), last = shown.length ? shown[shown.length - 1] : null;
        if (dir === 'up') return cur === last ? link : null;
        return cur === link ? last : null;
    }
    // Up and down from a card of a row go to the row above and the row below, to the card that
    // stands nearest there, which is the last one of a row with fewer cards. By distance alone a
    // short row was passed over: up from the third card under the Hubs row, which holds one or two
    // cards, went to a category chip, and to the Hubs row only from the card right under a hub.
    function rowCross(cur, dir) {
        var sect = closest(cur, 'sect'), rows = $('rows');
        if (!sect || !rows || sect.parentNode !== rows || sect.classList.contains('grid') || !closest(cur, 'strip')) return null;
        var to = dir === 'up' ? sect.previousElementSibling : sect.nextElementSibling;
        if (!to || !to.classList || !to.classList.contains('sect') || to.classList.contains('grid')) return null;
        var a = cur.getBoundingClientRect(), ax = (a.left + a.right) / 2, best = null, near = 1e9;
        Array.prototype.forEach.call(to.querySelectorAll('.strip .card.f'), function (c) {
            if (c.disabled || !inRow(c)) return;
            var r = c.getBoundingClientRect(), d = Math.abs((r.left + r.right) / 2 - ax);
            if (d < near) { near = d; best = c; }
        });
        return best;
    }
    // Scroll whatever clips the element so that it shows: a row of cards sideways, the page and the
    // variant list vertically. Rows and the page have overflow hidden; their scroll offsets still work.
    function reveal(el) {
        var strip = closest(el, 'strip');
        if (strip) {
            // The card at its resting size: the focused one is scaled up, and measured that way (or
            // halfway through the transition) the sixth card of a row that fits six looked as if it
            // stuck out, so the whole row moved a little (#126). The scale keeps the centre in place.
            // The room kept at each side is the strip's own padding, which is where a row at rest
            // has its first and its sixth card.
            var sr = strip.getBoundingClientRect(), er = el.getBoundingClientRect(), cs = window.getComputedStyle(strip);
            var mid = (er.left + er.right) / 2, half = el.offsetWidth / 2, left = mid - half, right = mid + half;
            var padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0;
            // A row moves by whole cards, so the first card it shows always stands where the first
            // card of a row at rest stands, and nothing of the card before it shows at the edge.
            var pitch = el.offsetWidth + (parseFloat(window.getComputedStyle(el).marginRight) || 0);
            if (left < sr.left + padL) strip.scrollLeft = el.offsetLeft - padL;
            else if (right > sr.right - padR) strip.scrollLeft = Math.ceil((strip.scrollLeft + right - sr.right + padR) / pitch - 0.01) * pitch;
        }
        var boxes = [closest(el, 'vscroll'), closest(el, 'page')];
        boxes.forEach(function (box) {
            if (!box) return;
            var br = box.getBoundingClientRect(), r = el.getBoundingClientRect(), m = 20;
            if (box === pageEl && !closest(el, 'sect') && !closest(el, 'group') && !closest(el, 'panel')) { box.scrollTop = 0; return; }
            // A card in the first line of its section brings the section's heading along.
            var sect = box !== pageEl && closest(el, 'sect'), top = r.top;
            // The rows of the store stand in fixed places (#126): the list moves by whole rows, so
            // the first row it shows always stands where the first row stands when the store opens,
            // going down and going up. It used to move just far enough to show the card, which
            // left the rows at one height going down and at another going up.
            if (sect && rowsFit && box.id === 'rows') {
                var all = Array.prototype.slice.call(box.querySelectorAll('.sect')), i = all.indexOf(sect), pad = parseFloat(window.getComputedStyle(box).paddingTop) || 0;
                var below = function (s) { return s.getBoundingClientRect().top - br.top - pad; };
                var first = 0, near = 1e9;
                all.forEach(function (s, n) { var d = Math.abs(below(s)); if (d < near) { near = d; first = n; } });
                if (i < first) first = i; else if (i > first + rowsFit - 1) first = i - rowsFit + 1;
                var by = Math.round(below(all[first]));
                if (by) box.scrollTop += by;
                return;
            }
            // One category or a search (#126): the list moves by whole lines of cards.
            // The list shows from the first line that still leaves this card's line whole.
            if (sect && lineStops.length && box.id === 'rows' && sect.classList.contains('lines')) {
                var line = -1, firstLine = lineFirst;
                lineStops.forEach(function (l, n) { if (l.cards.indexOf(el) >= 0) line = n; });
                if (line < 0) return;
                if (line < firstLine) firstLine = line;
                else while (firstLine < line && lineStops[line].bottom - lineStops[firstLine].start + LINE_ROOM > linesRoom) firstLine++;
                showLines(box, firstLine);
                return;
            }
            if (sect) { var sr2 = sect.getBoundingClientRect(); if (r.top - sr2.top < 90) top = sr2.top + m - 6; }
            // The first app of a group on the TV page brings the group's heading along (#126):
            // coming back up, "Up to date" stood cut in half above its first app.
            var grp = box !== pageEl && closest(el, 'group'), lab = grp && el === grp.firstElementChild ? grp.previousElementSibling : null;
            if (lab && lab.classList.contains('glabel')) top = lab.getBoundingClientRect().top + m;
            if (top < br.top + m) box.scrollTop -= (br.top + m - top);
            else if (r.bottom > br.bottom - m) box.scrollTop += (r.bottom - br.bottom + m);
        });
    }
    function closest(el, cls) {
        for (var n = el; n && n !== document.body; n = n.parentNode) if (n.classList && n.classList.contains(cls)) return n;
        return null;
    }

    function move(dir) {
        var cur = document.activeElement, all = focusables();
        if (!cur || all.indexOf(cur) < 0) { if (all.length) focus(sheet ? (sheetEl.querySelector('[data-default]') || all[0]) : all[0]); return; }
        // On the TV page the panel on the right belongs to the selected row: right from a row goes to
        // the panel's first button, left from the panel's first button back to that row. By distance
        // alone the search box at the top won from the first row (#29).
        // Inside the panel the buttons are a line of their own (#126): left goes to the button
        // before, and only from the first one to the row; up goes to the header and down nowhere.
        // Left went to the row from every button, and up and down went to whichever row of the
        // list stood nearest, which selected another app.
        var inPanel = !sheet && view === 'tv' && !!closest(cur, 'tvpanel');
        if (!sheet && view === 'tv') {
            var pb = all.filter(function (el) { return closest(el, 'tvpanel'); }), upd = pageEl.querySelector('[data-k="updall"]');
            if (dir === 'right' && closest(cur, 'tvlist') && pb.length) return focus(pb[0]);
            // "Update all" stands right above the panel: up from any of the panel's buttons goes to
            // it, and down from it to the panel's first button. By distance, up from a wide button
            // passed it for the header, and down from it landed on Uninstall.
            if (dir === 'up' && inPanel && upd && !upd.disabled) return focus(upd);
            if (dir === 'down' && cur === upd && pb.length) return focus(pb[0]);
        }
        // An app's sheet (#185): right from a variant goes to the buttons at the foot, Install
        // first, and left from the first of them goes back to the variant the focus came from. The
        // buttons stand under the list, so from the tenth of forty variants Install was thirty
        // presses down. Right does not pick the row: in 0.3.53 it did, and a row was picked that
        // nobody had pressed OK on. Only OK picks, and Install installs the picked build.
        if (sheet && sheet.mode === 'app' && (dir === 'left' || dir === 'right')) {
            var foot = all.filter(function (el) { return !!closest(el, 'sfoot'); }), row = cur.getAttribute('data-var');
            if (dir === 'right' && row) {
                if (foot.length) { sheet.from = parseInt(row, 10); focus(foot[0]); }
                return;
            }
            if (dir === 'left' && cur === foot[0]) {
                var back = (sheet.from != null && sheetEl.querySelector('[data-k="var:' + sheet.from + '"]')) || sheetEl.querySelector('[data-k="var:' + sheet.v + '"]');
                if (back) return focus(back);
            }
        }
        if (!sheet && (dir === 'left' || dir === 'right')) { var step = rowStep(cur, dir); if (step !== undefined) { if (step) focus(step); return; } }
        if (!sheet && (dir === 'up' || dir === 'down')) { var turn = rowTurn(cur, dir) || rowCross(cur, dir); if (turn) return focus(turn); }
        var a = cur.getBoundingClientRect(), ax = (a.left + a.right) / 2, ay = (a.top + a.bottom) / 2, best = null, bestScore = 1e9, curList = closest(cur, 'vscroll');
        all.forEach(function (el) {
            // A card its row does not show is not a place to go to from outside that row: from
            // "Show all" the nearest thing to the right was such a card in another row (#126).
            if (el === cur || !inRow(el)) return;
            if (inPanel && closest(el, 'tvlist')) return;
            var b = el.getBoundingClientRect(), bx = (b.left + b.right) / 2, by = (b.top + b.bottom) / 2, main, cross;
            // Left and right stay on their own line: by distance alone, right from the Settings
            // gear went down to a row's "Show all" and left from the first card of a grid went up
            // to a category chip (#126).
            if ((dir === 'left' || dir === 'right') && (b.bottom <= a.top || b.top >= a.bottom)) return;
            // From outside a list, only what the list shows is a place to go to: a row that has
            // scrolled up out of it lies behind the header and the chips, where it was the nearest
            // thing to the gear and to a chip (#126). Inside the list the scroll follows the focus.
            var list = closest(el, 'vscroll');
            if (list && list !== curList) { var lr = list.getBoundingClientRect(); if (by < lr.top || by > lr.bottom) return; }
            if (dir === 'left') { if (b.right > a.left + 4 && bx >= ax) return; main = a.left - b.right; cross = Math.abs(by - ay); }
            else if (dir === 'right') { if (b.left < a.right - 4 && bx <= ax) return; main = b.left - a.right; cross = Math.abs(by - ay); }
            else if (dir === 'up') { if (b.bottom > a.top + 4 && by >= ay) return; main = a.top - b.bottom; cross = Math.abs(bx - ax); }
            else { if (b.top < a.bottom - 4 && by <= ay) return; main = b.top - a.bottom; cross = Math.abs(bx - ax); }
            var score = Math.max(main, 0) + cross * (dir === 'left' || dir === 'right' ? 3 : 0.6);
            if (score < bestScore) { bestScore = score; best = el; }
        });
        if (best) return focus(best);
        if (inPanel && dir === 'left' && tvSel) { var row = pageEl.querySelector('[data-k="tv:' + tvSel.key.replace(/"/g, '\\"') + '"]'); if (row) return focus(row); }
        // Nothing left to move to: what follows may be text only (the tables and QR codes at the end
        // of Settings), so the list itself scrolls on. In a sheet only: under the last row of the
        // store there is nothing to read, and the row moved up a little for it (#126).
        if (sheet && (dir === 'down' || dir === 'up')) { var box = closest(cur, 'vscroll'); if (box) box.scrollTop += dir === 'down' ? 260 : -260; }
    }

    function back() {
        if (popup) { answerPop(); return; }
        if (sheet) {
            if (sheet.mode === 'settings' && confirmingAdult) { confirmingAdult = false; renderSheet(); focusKey('opt:showAdult'); return; }
            if (sheet.mode === 'source') { answerOffer(false); return; }
            if (sheet.mode === 'plugin') { answerPlugOffer(false); return; }
            if (sheet.mode === 'plugins') {
                if (plugAsk) { var pa = plugAsk; plugAsk = null; renderSheet(); focusKey('plugtoggle') || focusKey('plugrow:' + pa); return; }
                if (plugSel) { var ps = plugSel; plugSel = null; renderSheet(); focusKey('plugrow:' + ps); return; }
                sheet = { mode: 'settings' }; renderSheet(); focusKey('plugopen'); return;
            }
            if (sheet.mode === 'backup') { backupToSettings(); return; }
            if (sheet.mode === 'autoapps') { sheet = { mode: 'settings' }; renderSheet(); focusKey('autoappsopen'); return; }
            if (sheet.mode === 'language') { sheet = { mode: 'settings' }; renderSheet(); focusKey('langopen'); return; }
            if (sheet.mode === 'restore') { if (restoreState && restoreState.done) location.reload(); else answerRestore(false); return; }
            if (sheet.mode === 'remove' && sheet.state === 'busy') return;   // the TV is at it; the answer comes
            if (sheet.mode === 'settings' && srcSel) { var sid = srcSel; if (srcConfirm) { srcConfirm = false; renderSheet(); focusKey('srcremove'); return; } srcSel = null; renderSheet(); focusKey('srcrow:' + sid); return; }
            if (sheet.mode === 'settings' && certSel) { var id = certSel; if (certConfirm) { certConfirm = false; renderSheet(); focusKey('certremove'); return; } certSel = null; renderSheet(); focusKey('certrow:' + id); return; }
            closeSheet(); return;
        }
        if (document.activeElement === searchEl && query) { query = ''; searchEl.value = ''; renderPage(); return; }
        if (view === 'tv' && query) { query = ''; searchEl.value = ''; renderPage(); focusFirst(); return; }
        if (view === 'tv') { view = 'install'; renderPage(); focusFirst(); return; }
        if (chip !== 'all' || query) {
            var from = chip !== 'all' && !query ? chipFrom : null;
            chip = 'all'; query = ''; searchEl.value = ''; chipFrom = null; renderPage();
            if (from) putRowsBack(from.at);
            (from && focusKey(from.key)) || focusFirst(); return;
        }
        try { tizen.application.getCurrentApplication().exit(); } catch (x) {}
    }

    // The search box stays read-only while the remote moves over it: the TV opens its keyboard for any
    // text field that takes focus, so passing the box on the way to Settings popped the keyboard up.
    // OK on the box makes it editable and opens the keyboard; Done, Cancel or Back closes it again.
    function typing() { return document.activeElement === searchEl && !searchEl.readOnly; }
    function startTyping() {
        searchEl.blur();
        searchEl.readOnly = false;
        searchEl.focus();   // focus again now that it is editable, so the keyboard opens
        try { var n = searchEl.value.length; searchEl.setSelectionRange(n, n); } catch (x) {}
    }
    function stopTyping() {
        searchEl.readOnly = true;
        if (document.activeElement === searchEl) { searchEl.blur(); searchEl.focus(); }   // closes the keyboard, keeps the focus ring
    }
    searchEl.readOnly = true;
    searchEl.addEventListener('blur', function () { if (!searchEl.readOnly) searchEl.readOnly = true; });

    document.addEventListener('keydown', function (e) {
        var k = e.keyCode, inInput = typing();
        lastKey = Date.now();
        // Inside a plugin's frame the remote is the plugin's: RETURN comes back out.
        if (plugInside) {
            e.preventDefault();
            if (k === KEY.RETURN || k === KEY.ESC || k === KEY.BACK) { plugLeave(); return; }
            var name = k === KEY.LEFT ? 'left' : k === KEY.RIGHT ? 'right' : k === KEY.UP ? 'up' : k === KEY.DOWN ? 'down' : k === KEY.ENTER ? 'enter' : '';
            if (name) plugSay({ type: 'key', key: name });
            return;
        }
        if (inInput && (k === KEY.ENTER || k === KEY.IME_DONE || k === KEY.IME_CANCEL || k === KEY.RETURN || k === KEY.ESC)) { e.preventDefault(); stopTyping(); return; }
        if (k === KEY.RETURN || k === KEY.ESC || (k === KEY.BACK && !inInput)) { e.preventDefault(); back(); return; }
        if (inInput && (k === KEY.LEFT || k === KEY.RIGHT) && searchEl.value) return;   // the caret
        if (k === KEY.LEFT) { e.preventDefault(); move('left'); }
        else if (k === KEY.RIGHT) { e.preventDefault(); move('right'); }
        else if (k === KEY.UP) { e.preventDefault(); move('up'); }
        else if (k === KEY.DOWN) { e.preventDefault(); move('down'); }
        else if (k === KEY.ENTER && !inInput) { e.preventDefault(); activate(document.activeElement); }
    });
    document.addEventListener('click', function (e) {
        for (var n = e.target; n && n !== document.body; n = n.parentNode) if (n.classList && n.classList.contains('f')) { focus(n); activate(n); return; }
    });
    // The box searches the page it stands above: the catalog on the store, the TV's apps under On the TV.
    searchEl.addEventListener('input', function () { query = searchEl.value.trim(); renderPage(); });

    // ---- the API a head drives over the web inspector (#844 phase 3) ------------------------------
    function setReady(ping) {
        var was = armed();
        ready = ping; renderFoot();
        if (armed() !== was && !loading) { renderPage(); if (!sheet) focusFirst(); else renderSheet(); }
        renderHeader();
    }
    window.A2SStore = {
        version: VERSION,
        status: function () { return new Promise(function (resolve) { xhr('GET', '/ping', null, function (err, res) { resolve(err ? { ok: false, error: err.message } : res); }); }); },
        // A head arms right after installing, while the service may still be starting (first
        // launch after an install takes seconds): keep trying for 15 s before giving up.
        setCertificate: function (certs) {
            return new Promise(function (resolve) {
                var tries = 0;
                (function post() {
                    xhr('POST', '/cert', certs, function (err, res) {
                        if (err && ++tries < 30) return setTimeout(post, 500);
                        if (err) return resolve({ ok: false, error: err.message });
                        if (res && res.ok) setReady({ ok: true, certReady: true, certCount: res.certCount || 1, certNames: certs && certs.certificates ? certs.certificates.map(function (c) { return c.name; }) : [], certificates: res.certificates || null, ownIp: ready && ready.ownIp, node: ready && ready.node });
                        resolve(res || { ok: false, error: 'no answer from the service' });
                    });
                })();
            });
        },
        // Send sources to TV (#82, Apps2Samsung#1018): [{ url, repositoryId, fingerprint, name?,
        // publicKeyPem? }], the signed repositories the user approved in Apps2Samsung. Each one is
        // checked by the service and shown on the TV for a yes or no; the promise resolves once all
        // are answered: { ok, results: [{ url, repositoryId, added, name?, error? }] }. /ping's
        // sources (A2SStore.status()) says what the TV holds at any time.
        addSources: function (list) {
            return new Promise(function (resolve) {
                list = Array.isArray(list) ? list : list ? [list] : [];
                var results = [], left = list.length;
                if (!left) return resolve({ ok: true, results: [] });
                list.forEach(function (src, i) {
                    offerSource(src && typeof src === 'object' ? src : {}, function (r) { results[i] = r; if (--left === 0) resolve({ ok: true, results: results }); });
                });
            });
        },
        // Send plugins to TV (#206): [{ url }], the plugins added by address in Apps2Samsung. Each
        // one is read by the service and shown on the TV for a yes or no; the promise resolves once
        // all are answered: { ok, results: [{ url, added, id?, name?, error? }] }. plugins() says
        // what the TV holds: [{ id, url, from, on, name }].
        addPlugins: function (list) {
            return new Promise(function (resolve) {
                list = Array.isArray(list) ? list : list ? [list] : [];
                var results = [], left = list.length;
                if (!left) return resolve({ ok: true, results: [] });
                list.forEach(function (src, i) {
                    offerPlugin(src && typeof src === 'object' ? src : { url: src }, function (r) { results[i] = r; if (--left === 0) resolve({ ok: true, results: results }); });
                });
            });
        },
        plugins: function () { return plugs.map(function (e) { return { id: e.id, url: e.url, from: e.from, on: e.on, name: e.plugin ? e.plugin.name : null }; }); },
        // Backup and restore of TV-Store's own data (#146), for Apps2Samsung's Backup & restore.
        // backup({ secrets: false }) leaves the certificates and the apps' settings out. Resolves
        // { ok, backup }: the object to keep as it is (service/backup.js has the format).
        backup: function (opts) {
            return new Promise(function (resolve) {
                withUploadToken(function () {
                    xhr('POST', '/backup/make', { token: uploadToken, page: pageState(), app: backupMeta(), secrets: !(opts && opts.secrets === false) }, function (err, res) {
                        resolve(err ? { ok: false, error: err.message } : res || { ok: false, error: 'no answer from the service' });
                    });
                });
            });
        },
        // restore(backup): the object backup() gave, or its JSON text. The service checks it, the TV
        // shows what it holds, and the promise resolves once the person at the TV answered:
        // { ok: true, restored: true, applied: { certificates, sources, userSettings } }, or
        // { ok: true, restored: false, error } when declined, or { ok: false, error } when the
        // service refused the file. TV-Store starts again after a restore.
        restore: function (data) {
            return new Promise(function (resolve) {
                withUploadToken(function () {
                    xhr('POST', '/backup/take', { token: uploadToken, backup: data }, function (err, res) {
                        if (err || !res || !res.ok || !res.restore) return resolve({ ok: false, error: err ? err.message : (res && res.error) || 'no answer from the service' });
                        restoreWaiters[res.restore.id] = { resolve: resolve, at: Date.now() };
                    });
                });
            });
        }
    };

    // Until a head arms the TV, ask the service now and then, so the first-run screen turns into the
    // store by itself (an arm from an older head never touches this page's API). The same tick asks
    // for a file sent from a phone or PC (#30) and shows it once, when no sheet is open.
    setInterval(function () {
        if (loading || problem || reviving) return;
        nextOffer(); nextPlugOffer();
        if (!armed()) xhr('GET', '/ping', null, function (err, res) { if (!err) setReady(res); });
        refreshRelay();
        if (!document.hidden && Date.now() >= catalogDue) refreshCatalog();
        showCatalog();
        autoUpdate();
        sendPlan();
        pushStore(true);
        xhr('GET', '/uploads', null, function (err, res) {
            if (err || !res) { if (++missed >= 3) revive(); return; }
            missed = 0;
            takeAuto(res.auto);
            takePlugOffers(res.pluginOffers);
            if (backupTick(res)) return;
            var was = upload; upload = res.pending || null;
            // Sent for a USB drive to be installed right away (Apps2Samsung#1275): no question here.
            if (upload && upload.id !== seenUpload && upload.auto && !(job && job.running)) { seenUpload = upload.id; autoUpload(); return; }
            if (upload && upload.id !== seenUpload && !upload.auto && !sheet) { seenUpload = upload.id; openSheet({ mode: 'upload' }); return; }
            if (sheet && sheet.mode === 'upload' && (!!was !== !!upload || (was && upload && was.id !== upload.id))) renderSheet(true);
        }, null, 2500);
    }, 3000);
    // The small copies of the TV's own icons, one at a time while the remote rests.
    if (thumbsWork) setInterval(nextThumb, 250);

    // The service can die while TV-Store stays open: a TV put to sleep with the store on screen came
    // back with the page but no service, and every action failed. When the TV wakes the page up, or
    // the service misses three ticks in a row, start it again the way boot does. config.xml asks the
    // platform to restart it too (auto-restart); this covers the TVs that do not.
    var missed = 0, reviving = false;
    function revive() {
        if (reviving || loading || problem) return;
        reviving = true; missed = 0;
        startService(function (err, ping) {
            reviving = false;
            if (err) { problem = { title: tr('The TV-Store service stopped'), short: tr('Service stopped'), text: err.message + ' ' + tr('Close TV-Store and open it again; if it keeps happening, reinstall it from Apps2Samsung.') }; if (sheet) closeSheet(); renderPage(); focusFirst(); return; }
            withUploadToken(function () {});
            setReady(ping); syncVerbose(); syncUsb(); syncAddress(); handPage();
        });
    }
    document.addEventListener('visibilitychange', function () {
        if (document.hidden || loading || problem || reviving) return;
        xhr('GET', '/ping', null, function (err, res) { if (err || !res) revive(); else setReady(res); }, null, 2500);
        // What is on the TV, read again: TV-Store stays in the background while another app is in
        // front, and an app that was updated from there (Vetro updating itself, Apps2Samsung on a
        // phone) kept its old version and its Update here until TV-Store was started anew or
        // installed it once more. This is the platform's own list, not the one over sdb.
        if (job && job.running) return;
        readInstalled(function (map) {
            if (!map || !Object.keys(map).length || JSON.stringify(map) === JSON.stringify(installed)) return;
            setInstalled(map); planDue = 0;
            if (sheet) return;
            var at = document.activeElement && document.activeElement !== searchEl ? document.activeElement.getAttribute('data-k') : null;
            renderPage(); if (at) focusKey(at) || focusFirst();
        });
    });

    // ---- opened on an app by another app (#102) ----------------------------------------------------
    // Another app on the TV (Vetro's "Get apps", say) can launch TV-Store with an app control whose data
    // has `app`: a catalog name ("Jellyfin"), a package id or an app id. TV-Store then opens that app's
    // page, where the user decides; nothing installs by itself. Once per request: the boot reads the
    // one TV-Store was started with, the appcontrol event a later one while TV-Store is already open.
    var requestedHandled = null;
    function requestedApp() {
        try {
            var req = tizen.application.getCurrentApplication().getRequestedAppControl();
            var data = (req && req.appControl && req.appControl.data) || [];
            for (var i = 0; i < data.length; i++)
                if (data[i].key === 'app' && data[i].value && data[i].value.length) return String(data[i].value[0]).trim();
        } catch (e) { /* not started with an app control */ }
        return null;
    }
    function findRequested(want) {
        var w = want.toLowerCase();
        var byName = catalogApps.filter(function (x) { return (x.name || '').toLowerCase() === w; });
        if (byName.length) return byName.filter(function (x) { return x.source === 'official'; })[0] || byName[0];
        for (var i = 0; i < catalogApps.length; i++) {
            var vs = catalogApps[i].variants || [];
            for (var j = 0; j < vs.length; j++)
                if ((vs[j].packageId && vs[j].packageId.toLowerCase() === w) || (vs[j].appId && vs[j].appId.toLowerCase() === w)) return catalogApps[i];
        }
        return null;
    }
    function openRequested() {
        var want = requestedApp();
        if (!want || want === requestedHandled || loading || problem) return;
        requestedHandled = want;
        var x = findRequested(want);
        if (!x) { try { console.log('[TV-Store] asked to open "' + want + '", which is not in the catalog'); } catch (e) {} return; }
        if (sheet && sheet.mode === 'job' && job && job.running) return; // an install is on screen: leave it
        if (sheet) closeSheet();
        openApp(x);
    }
    window.addEventListener('appcontrol', function () { requestedHandled = null; openRequested(); });

    // ---- boot -------------------------------------------------------------------------------------
    renderHeader(); renderFoot(); renderPage(); readDevice(); readLocale();
    withUploadToken(function () {});
    startService(function (err, ping) {
        if (err) { loading = false; problem = { title: tr('The TV-Store service did not start'), short: tr('Service stopped'), text: err.message + ' ' + tr('Close TV-Store and open it again; if it keeps happening, reinstall it from Apps2Samsung.') }; renderPage(); focusFirst(); return; }
        ready = ping; renderFoot(); syncVerbose(); syncUsb(); syncAddress(); handPage();
        // An update that landed is said once, in a toast, and put away. A marker that names neither
        // this version nor the one that sent it is about an update that was followed by another:
        // nothing to say about it. Only one that did not land stays, as a notice with a Got it.
        if (ping && ping.selfUpdate) {
            var so = selfOutcome(ping.selfUpdate);
            if (so === 'not-landed') selfResult = { mark: ping.selfUpdate, outcome: so };
            else {
                xhr('POST', '/selfupdate/ack', { version: VERSION }, function () {});
                if (so === 'landed') toast(tr('TV-Store updated itself to v{0}.', VERSION));
            }
        }
        loadLang(function () { readInstalled(function (map) {
            setInstalled(map);
            xhr('GET', '/catalog', null, function (err, cat) {
                if (err) { loading = false; problem = { title: tr('The catalog did not load'), short: tr('No catalog'), text: err.message + '.' }; renderPage(); focusFirst(); return; }
                useCatalog(cat);
                loading = false; rebuild(); renderPage(); focusFirst();
                openRequested();
                // The independent repositories (#82) after the official catalog, which shows meanwhile:
                // a slow one takes up to a minute. One that fails says so in Settings and drops out,
                // and none at all leaves the store as it was.
                loadSources(false, function () {
                    var at = document.activeElement && document.activeElement.getAttribute('data-k');
                    rebuild(); storeComplete = true;
                    if (!sheet) { renderPage(); focusKey(at) || focusFirst(); } else renderHeader();
                    nextOffer();
                    // What the service updated while TV-Store was closed (#157), before the screen updates anything itself.
                    xhr('GET', '/uploads', null, function (err, res) { takeAuto(!err && res ? res.auto : null); }, null, 5000);
                    // An app from an independent repository is only known now.
                    if (requestedApp() && requestedApp() !== requestedHandled) openRequested();
                });
            });
        }); });
    });
})();
