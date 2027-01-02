/* The screens the layout test (test/layout.test.js) walks to, and the TV each one stands on.
 * Runs in the browser, before stand-in.js and the page's own script. Not a test itself.
 *
 * A scene: { cfg, steps }. cfg is what the stand-in TV and service are like (stand-in.js reads
 * it); steps bring the page to the screen that is measured:
 *   'click:<selector>'  a press of OK on that element (the page's own click handler)
 *   'key:<name>'        one key of the remote: left, right, up, down, ok, return
 *   'type:<text>'       the search box
 *   'wait:<ms>'         let the page's clocks run
 *   'run:<name>'        one of RUN below, for what no key reaches
 *   'focus:<selector>'  not a step but a check on the way: the focus is on that element
 *   'see:<selector>'    the same for what the page shows: there is such an element
 */
(function () {
    'use strict';
    function sha(c) { return 'sha256:' + new Array(65).join(c); }
    function asset(file, pkg, version, more) {
        var a = { name: file, browser_download_url: 'https://dl.test/' + file, digest: sha('a'), package_id: pkg, app_id: pkg + '.App', package_version: version };
        Object.keys(more || {}).forEach(function (k) { a[k] = more[k]; });
        return a;
    }
    function entry(name, file, category, description, more) {
        var e = { name: name, file: file, variant: name, category: category, description: description, repo: 'https://github.com/' + name.toLowerCase().replace(/[^a-z]/g, '') + 'dev/' + file.replace(/\..*$/, ''), added: '2026-01-10' };
        Object.keys(more || {}).forEach(function (k) { e[k] = more[k]; });
        return e;
    }

    // A catalog with one of everything the page says something about: an app with many builds, one
    // with an update, a beta, a paid one, an adult one, one for a newer Tizen, one that needs a
    // phone or PC, a Partner one, TV-Store itself, and a category with more apps than a row shows.
    function catalog(cfg) {
        var community = [
            entry('Fladder', 'Fladder.wgt', 'media', 'A Jellyfin client with a clean look and offline sync.'),
            entry('Streamyfin', 'Streamyfin.wgt', 'media', 'Jellyfin client that downloads for the road.'),
            entry('Plexus', 'Plexus.wgt', 'media', 'Plex for older Samsung sets.'),
            entry('Kodi Remote', 'KodiRemote.wgt', 'media', 'Control Kodi from the TV.'),
            entry('MediaBox', 'MediaBox.wgt', 'media', 'Plays files from a network share.'),
            entry('TVapp', 'TVapp.wgt', 'iptv', 'Live TV channels from your provider list.'),
            entry('IPTV Nova', 'IptvNova.wgt', 'iptv', 'An IPTV player with a programme guide.', { flags: ['paid'] }),
            entry('Nightline', 'Nightline.wgt', 'streaming', 'Streams for grown-ups.', { adult: true, flags: ['freemium'] }),
            entry('RetroArch', 'RetroArch.tpk', 'games', 'Emulators for classic consoles, with controller support.', { cert_level: 'partner', required_version: '9.0' }),
            entry('Pixel Quest', 'PixelQuest.wgt', 'games', 'A small platform game.', { added: new Date().toISOString().slice(0, 10) }),
            entry('Cast Receiver', 'CastReceiver.wgt', 'casting', 'Takes a cast from a phone.'),
            entry('TV-Store', 'TV-Store.wgt', 'tools', 'This store. It installs apps on the TV by itself.'),
            entry('Root Tool', 'RootTool.wgt', 'tools', 'Opens up the TV for tinkering.', { flags: ['root'] }),
            entry('No Hash', 'NoHash.wgt', 'tools', 'An app whose file has no published hash.'),
            entry('TizenTube', 'TizenTube.wgt', 'streaming', 'YouTube without ads, with SponsorBlock.', { group: 'TizenTube', variant: 'TizenTube (reisxd)', beta: { file: 'TizenTube.wgt.beta', version: '2.1.0-beta.3', sha256: new Array(65).join('b') } }),
            entry('TizenTube Cobalt', 'TizenTubeCobalt.tpk', 'streaming', 'YouTube without ads, with SponsorBlock.', { group: 'TizenTube', variant: 'TizenTube Cobalt (native)' })
        ];
        if (cfg.moved) community[0].moved_to = { url: 'https://fladder.example/repo/resolved.json.signed', fingerprint: new Array(65).join('c') };
        if (cfg.appSettings) community[10].user_settings = [{ key: 'server', label: 'Server address', find: 'SERVER', required: true }];
        var assets = community.map(function (e, i) {
            var pkg = e.file === 'TV-Store.wgt' ? 'A2STVStore' : ('Comm' + i + 'Pkg000').slice(0, 10);
            var a = asset(e.file, pkg, e.file === 'TV-Store.wgt' ? (cfg.selfLatest || '0.3.85') : '1.' + i + '.0');
            if (e.file === 'TV-Store.wgt') a.app_id = 'A2STVStore.Store';
            if (e.file === 'NoHash.wgt') delete a.digest;
            return a;
        });
        var jelly = ['10.11.z', '10.10.z', '10.9.z', '10.8.z', 'master', '10.11.z-OblongIcon'].map(function (t, i) {
            return asset('Jellyfin-' + t + '.wgt', 'JellyPkg00', '10.' + (11 - i) + '.3');
        });
        return {
            schemaVersion: cfg.newerCatalog ? 99 : 1,
            providers: [
                { id: 'jellyfin-tizen-builds', ok: true, url: 'https://api.github.com/repos/jeppevinkel/jellyfin-tizen-builds/releases', releases: [{ assets: jelly }] },
                { id: 'moonfin', ok: true, url: 'https://api.github.com/repos/moonfin/moonfin/releases', releases: [{ assets: [asset('Moonfin.wgt', 'MoonPkg001', '1.1.0')] }] },
                { id: 'community', ok: true, url: 'https://api.github.com/repos/Apps2Samsung/community/releases',
                  catalog: { schemaVersion: 1, apps: community, removed: [{ name: 'Old Player', category: 'media', reason: 'abandoned', note: 'Its developer stopped working on it.', since: '2026-03-01' }] },
                  releases: [{ assets: assets, beta_assets: [{ name: 'TizenTube.wgt.beta', browser_download_url: 'https://dl.test/TizenTube-beta.wgt', digest: sha('b') }] }] }
            ]
        };
    }

    // One independent repository (#82), for the From chips, the source badges and Settings, Sources.
    function source() {
        return {
            repositoryId: 'indie-apps', name: 'Indie Apps', maintainer: 'Sam Maker', domain: 'indie.example', url: 'https://indie.example/resolved.json.signed',
            fingerprint: new Array(33).join('ab'), enabled: true, ok: true, apps: 1, lastOkAt: new Date().toISOString(), lastGeneratedAt: new Date().toISOString(),
            manifest: { schemaVersion: 1, providers: [{ id: 'indieplayer', ok: true, displayName: 'Indie Player', category: 'media', buildInfo: { name: 'Indie Player', description: 'A player from an independent repository.' },
                                                        releases: [{ assets: [asset('IndiePlayer.wgt', 'IndiePkg01', '0.9.0')] }] }] }
        };
    }
    function plugin(on) {
        return { id: 'retro-corner', url: 'https://plugins.example/retro.json', domain: 'plugins.example', from: 'catalog', on: on, hasScript: false,
                 plugin: { id: 'retro-corner', category: 'games', name: 'Retro Corner', by: 'Retro Crew', tagline: 'Old games, kept running.', description: 'Emulators and old games in a corner of their own.',
                           colors: { ground: '#1A1030', panel: '#2A1B4A', panelFocus: '#3A2866', accent: '#F59E0B', accentStrong: '#FBBF24', text: '#FFFFFF', body: '#E5E0F5', muted: '#B0A6CC', markGround: '#3A2866' } } };
    }

    var ARMED = { certificates: [
        { id: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', name: 'Living room laptop', level: 'public', primary: true, notAfter: '2031-01-01T00:00:00Z' },
        { id: 'ffeeddccbbaa99887766554433221100', name: 'Partner phone', level: 'partner', notAfter: '2027-02-01T00:00:00Z' }] };
    // What is on the TV in most scenes: Jellyfin with an update, Moonfin up to date, TizenTube, and
    // two apps the catalog does not know.
    var ON_TV = { A2STVStore: '0.3.85', JellyPkg00: '10.10.3', MoonPkg001: '1.1.0', Comm14Pkg0: '1.14.0', Comm0Pkg00: '0.9.0', OtherPkg01: '2.0.0' };
    var TV_APPS = [
        { id: 'JellyPkg00.App', title: 'Jellyfin', version: '10.10.3', size: 9400000, removable: true },
        { id: 'MoonPkg001.App', title: 'Moonfin', version: '1.1.0', size: 3000000, removable: true },
        { id: 'Comm14Pkg0.App', title: 'TizenTube', version: '1.14.0', size: 2100000, removable: true },
        { id: 'OtherPkg01.App', title: 'Sideloaded Thing', version: '2.0.0', size: 512000, removable: true },
        { id: 'org.tizen.netflix-app', title: 'Netflix', version: '5.1.0', size: 88000000, removable: false }
    ];
    var FULL = { sources: true, plugins: true, relay: true, browser: true, installer: true, pins: true,
                 settings: { showAdult: true, showBeta: true, usbInstall: true, autoUpdateApps: true, autoUpdateChosen: true, hideSelfNotice: '9.9.9' } };

    function scene(cfg, steps) {
        var c = { armed: true, installed: ON_TV, tvApps: TV_APPS, settings: { hideSelfNotice: '9.9.9' } };
        Object.keys(cfg || {}).forEach(function (k) { c[k] = cfg[k]; });
        return { cfg: c, steps: steps || [] };
    }
    var WITH_VETRO = { vetrotvapp: '1.0.0' };
    Object.keys(ON_TV).forEach(function (k) { WITH_VETRO[k] = ON_TV[k]; });
    var JELLY = '[data-app="p:jellyfin-tizen-builds"]', MOON = '[data-app="p:moonfin"]', TUBE = '[data-app="c:TizenTube"]';

    window.LAYOUT_FIXTURE = { catalog: catalog, source: source, plugin: plugin, ARMED: ARMED };
    window.LAYOUT_SCENES = {
        // the store
        'store': scene({}, ['key:right', 'key:right']),
        'store-everything': scene(FULL, ['key:down', 'key:right']),
        // "Descriptions on the cards" on: the taller cards with two lines, the strip with one.
        'store-descriptions': scene({ settings: { cardDesc: true, hideSelfNotice: '9.9.9' } }, ['key:right', 'key:right']),
        // Hubs: the store opens on the hub and the strip says that hub; up from any card of the
        // row under the Hubs row goes to the hub that stands nearest, and the strip follows.
        'store-hubs': scene({ installed: WITH_VETRO }, ['focus:[data-k="card:vetro"]', 'see:.selcard.hub', 'key:down', 'key:right', 'key:right', 'key:right', 'see:.selcard:not(.hub)', 'key:up', 'focus:[data-k="card:vetro"]', 'see:.selcard.hub']),
        // Three rows down and along, and up again: every press goes one row up, also to a row
        // that has scrolled out of the list, and ends on the hub.
        'store-rows-up': scene({ installed: WITH_VETRO }, ['key:down', 'key:down', 'key:down', 'key:right', 'key:right', 'key:right', 'key:up', 'key:up', 'key:up', 'focus:[data-k="card:vetro"]', 'see:.selcard.hub']),
        'store-category': scene({}, ['click:[data-chip="media"]', 'key:down']),
        'store-search': scene({}, ['type:fin']),
        'store-search-nothing': scene({}, ['type:zzzz']),
        'store-moved': scene({ moved: true, newerCatalog: true }),
        'store-first-run': scene({ armed: false }),
        'store-no-service': scene({ down: true }, ['wait:60000']),
        // an app's sheet
        'app': scene({}, ['click:' + MOON]),
        'app-variants': scene(FULL, ['click:' + JELLY]),
        'app-all-variants': scene(FULL, ['click:' + JELLY, 'click:[data-act="allvars"]']),
        'app-beta': scene(FULL, ['click:' + TUBE]),
        'app-needs-a-head': scene({}, ['click:[data-app="c:TVapp"]']),
        'app-newer-tizen': scene({}, ['click:[data-app="c:RetroArch"]']),
        'app-not-armed': scene({ armed: false }, ['click:' + MOON]),
        'app-moved': scene({ moved: true, settings: { hideSelfNotice: '9.9.9' } }, ['click:[data-app="c:Fladder"]']),
        'app-usb': scene({ settings: { usbInstall: true, hideSelfNotice: '9.9.9' }, usb: true }, ['click:[data-app="c:Plexus"]', 'wait:500', 'click:[data-store="/opt/media/USBDriveA1"]']),
        'app-itself': scene({ selfLatest: '0.4.0' }, ['click:[data-app="c:TV-Store"]']),
        // installing, done, failed
        'installing': scene({ install: 'hang' }, ['click:[data-app="c:Plexus"]', 'click:[data-act="install"]', 'wait:2500']),
        'installing-usb-wait': scene({ install: 'hang-usb' }, ['click:[data-app="c:Plexus"]', 'click:[data-act="install"]', 'wait:2500']),
        'done': scene({ install: 'ok' }, ['click:[data-app="c:Plexus"]', 'click:[data-act="install"]', 'wait:2500']),
        'failed': scene({ install: 'fail' }, ['click:[data-app="c:Plexus"]', 'click:[data-act="install"]', 'wait:2500']),
        'failed-id-taken': scene({ install: 'taken' }, ['click:[data-app="c:Plexus"]', 'click:[data-act="install"]', 'wait:2500']),
        'failed-other-certificate': scene({ install: 'cert' }, ['click:[data-app="c:Plexus"]', 'click:[data-act="install"]', 'wait:2500']),
        // Settings and the pages under it
        'settings': scene({}, ['click:#gear']),
        'settings-everything': scene(FULL, ['click:#gear']),
        // a language picked in Settings: its name stands in the row
        'settings-language': scene({ settings: { language: 'es', hideSelfNotice: '9.9.9' } }, ['click:#gear']),
        // the page behind that row: every choice on a line of its own, the focus on the one in use
        'language': scene({}, ['click:#gear', 'click:[data-act="langopen"]', 'focus:[data-k="lang:"]', 'see:.opt.picked[data-lang=""] .radio.on']),
        'language-picked': scene({ settings: { language: 'es', hideSelfNotice: '9.9.9' } }, ['click:#gear', 'click:[data-act="langopen"]', 'focus:[data-k="lang:es"]', 'key:up', 'focus:[data-k="lang:en"]']),
        'settings-adult': scene({}, ['click:#gear', 'click:[data-opt="showAdult"]']),
        'settings-certificate': scene(FULL, ['click:#gear', 'click:[data-certrow]']),
        'settings-certificate-remove': scene(FULL, ['click:#gear', 'click:[data-certrow]', 'click:[data-act="certremove"]']),
        'settings-source': scene(FULL, ['click:#gear', 'click:[data-srcrow]']),
        'settings-source-remove': scene(FULL, ['click:#gear', 'click:[data-srcrow]', 'click:[data-act="srcremove"]']),
        'settings-end': scene(FULL, ['click:#gear', 'click:[data-k="stop:info"]', 'key:down', 'key:down', 'key:down']),
        'plugins': scene(FULL, ['click:#gear', 'click:[data-act="plugopen"]', 'click:[data-plugrow]']),
        'plugins-none': scene({}, ['click:#gear', 'click:[data-act="plugopen"]']),
        'auto-apps': scene(FULL, ['click:#gear', 'click:[data-act="autoappsopen"]']),
        'backup': scene({}, ['click:#gear', 'click:[data-act="backupopen"]', 'wait:500']),
        'source-offer': scene({}, ['run:offerSource', 'wait:500']),
        'upload': scene({ upload: true }, ['wait:3500']),
        // what TV-Store says about its own version
        'popup-update': scene({ selfLatest: '0.4.0', settings: {} }),
        'popup-update-failed': scene({ selfLatest: '0.4.0', settings: {}, selfFailed: true }),
        // On the TV
        'tv': scene(FULL, ['click:#tabTv', 'wait:500']),
        'tv-up-to-date': scene({}, ['click:#tabTv', 'wait:500', 'click:[data-app="p:moonfin"]', 'key:return']),
        'tv-other-app': scene({}, ['click:#tabTv', 'wait:500', 'click:[data-tvapp="tvapp:OtherPkg01.App"]', 'key:return']),
        'tv-built-in': scene({}, ['click:#tabTv', 'wait:500', 'click:[data-tvapp="tvapp:org.tizen.netflix-app"]', 'key:return']),
        'tv-uninstall': scene({}, ['click:#tabTv', 'wait:500', 'click:[data-act="tvremove"]']),
        'tv-search': scene({}, ['click:#tabTv', 'wait:500', 'type:fin']),
        'tv-list-not-read': scene({ tvApps: null }, ['click:#tabTv', 'wait:500'])
    };
    window.LAYOUT_RUN = {
        offerSource: function () { window.A2SStore.addSources([{ url: 'https://indie.example/resolved.json.signed', repositoryId: 'indie-apps', fingerprint: new Array(33).join('ab'), name: 'Indie Apps' }]); }
    };
})();
