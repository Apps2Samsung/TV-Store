/* Plugins (#206): a space of its own in the store, described by its maker in one JSON file.
 *
 * TV-Store holds nothing about any one plugin. The file says what the card in the Hubs row and the
 * space behind it look like, which catalog category the space shows, and, when the maker wants more
 * than that, where its script is. The script never runs in the store's own page: the screen puts it
 * in a closed frame (no network, no access to the page, the service or the platform) and talks to it
 * in messages.
 *
 * This file only reads and checks: check(text, url) turns a plugin file into the fixed set of fields
 * the screen draws, or throws with a sentence that says what is wrong. Nothing the file says is
 * passed on unchecked: a colour is a colour, an address is an https address, a text has an end.
 *
 *   {
 *     "schemaVersion": 1,
 *     "id": "retro-shelf",                    2 to 32 of a-z 0-9 -, the name the TV keeps it under
 *     "name": "Retro shelf",
 *     "by": "Someone",                        who makes it (optional)
 *     "mark": "RS",                           1 to 3 characters on the tile
 *     "tagline": "Emulators and front ends", the card's second line
 *     "description": "...",                   the space's own words, under its name
 *     "badge": "Experimental",                optional
 *     "category": "retro",                    the catalog category whose apps the space shows
 *     "heading": "Emulators",                above the apps (optional)
 *     "colors": { "ground", "panel", "panelFocus", "accent", "accentStrong", "text", "body", "muted", "markGround" },
 *                                             each #RRGGBB; one left out is the store's own
 *     "runtime": { "packageId", "name", "missing" },   optional: a package the space's apps need
 *     "script": "https://.../plugin.js",      optional
 *     "view": { "height": 240 }               optional: the room the script's frame gets, 60 to 420 px
 *   }
 */
'use strict';

var Buf = require('./compat.js');

var KNOWN_SCHEMA = 1;
var MAX_FILE = 64 * 1024, MAX_SCRIPT = 256 * 1024;
var ID = /^[a-z0-9][a-z0-9-]{1,31}$/;
var COLOR = /^#[0-9a-fA-F]{6}$/;
var COLORS = ['ground', 'panel', 'panelFocus', 'accent', 'accentStrong', 'text', 'body', 'muted', 'markGround'];
// What a plugin without colours of its own wears: the store's.
var DEFAULT_COLORS = { ground: '#0D1B2A', panel: '#1F2C3A', panelFocus: '#2B3A4B', accent: '#2DD4BF', accentStrong: '#2DD4BF', text: '#F4F7FB', body: '#9FB0C6', muted: '#9FB0C6', markGround: '#142638' };

function bad(m) { var e = new Error(m); e.code = 'BAD_PLUGIN'; return e; }

// A text of at most max characters, without control characters; '' when it is not a text.
function text(v, max) {
    if (typeof v !== 'string') return '';
    return v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/^\s+|\s+$/g, '').slice(0, max);
}

// An https address without a user name in it, or ''.
function httpsUrl(v) {
    var s = typeof v === 'string' ? v.replace(/^\s+|\s+$/g, '') : '';
    if (s.length > 500 || !/^https:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[^\s"'<>\\]*)?$/.test(s)) return '';
    return s;
}

function domainOf(u) { var m = /^https:\/\/([^\/:]+)/.exec(u || ''); return m ? m[1].toLowerCase() : ''; }

// The plugin a file describes. url: where it came from (kept, and what a relative "script" resolves
// against is not supported: the address is whole or it is no script).
function check(raw, url) {
    var src = Buffer.isBuffer(raw) ? raw : Buf.from(String(raw), 'utf8');
    if (src.length > MAX_FILE) throw bad('the plugin file is larger than ' + MAX_FILE + ' bytes');
    var o;
    try { o = JSON.parse(src.toString('utf8').replace(/^\uFEFF/, '')); } catch (e) { throw bad('the plugin file is not JSON (' + e.message + ')'); }
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw bad('the plugin file is not an object');
    var ver = parseInt(o.schemaVersion, 10);
    if (!(ver >= 1)) throw bad('the plugin file names no schemaVersion');
    if (ver > KNOWN_SCHEMA) throw bad('the plugin file is format version ' + ver + ', this TV-Store knows ' + KNOWN_SCHEMA + ': update TV-Store');
    var id = text(o.id, 40);
    if (!ID.test(id)) throw bad('the plugin\'s id must be 2 to 32 of a-z, 0-9 and -');
    var name = text(o.name, 40);
    if (!name) throw bad('the plugin has no name');
    var category = text(o.category, 40);
    if (!ID.test(category)) throw bad('the plugin names no catalog category (2 to 32 of a-z, 0-9 and -)');

    var colors = {}, given = o.colors && typeof o.colors === 'object' ? o.colors : {};
    COLORS.forEach(function (k) {
        if (given[k] == null) { colors[k] = DEFAULT_COLORS[k]; return; }
        if (typeof given[k] !== 'string' || !COLOR.test(given[k])) throw bad('the colour "' + k + '" is not of the form #RRGGBB');
        colors[k] = given[k].toUpperCase();
    });

    var p = {
        schemaVersion: ver, id: id, name: name, by: text(o.by, 40),
        mark: text(o.mark, 3) || name.slice(0, 1).toUpperCase(),
        tagline: text(o.tagline, 60), description: text(o.description, 400), badge: text(o.badge, 24),
        category: category, heading: text(o.heading, 60), colors: colors,
        runtime: null, script: '', view: null, url: url || '', domain: domainOf(url)
    };
    if (o.runtime != null) {
        var rt = o.runtime, pkg = rt && text(rt.packageId, 120);
        if (!pkg || !/^[A-Za-z0-9._-]+$/.test(pkg)) throw bad('the plugin\'s runtime names no package id');
        p.runtime = { packageId: pkg, name: text(rt.name, 40) || 'Runtime', missing: text(rt.missing, 120) };
    }
    if (o.script != null && o.script !== '') {
        p.script = httpsUrl(o.script);
        if (!p.script) throw bad('the plugin\'s script must be an https address');
        var h = o.view && parseInt(o.view.height, 10);
        p.view = { height: Math.max(60, Math.min(420, h > 0 ? h : 240)) };
    }
    return p;
}

// The plugins a catalog lists: [{ id, url }], from every provider's "plugins". An entry that is not
// an id with an https address is left out, and so is a second one with an id already seen.
function listed(catalog) {
    var out = [], seen = {};
    ((catalog && catalog.providers) || []).forEach(function (pr) {
        var list = pr && pr.catalog && pr.catalog.plugins;
        if (!Array.isArray(list)) return;
        list.forEach(function (e) {
            var id = e && text(e.id, 40), u = e && httpsUrl(e.url);
            if (!id || !ID.test(id) || !u || seen[id]) return;
            seen[id] = true; out.push({ id: id, url: u });
        });
    });
    return out;
}

module.exports = { check: check, listed: listed, httpsUrl: httpsUrl, domainOf: domainOf, KNOWN_SCHEMA: KNOWN_SCHEMA, MAX_FILE: MAX_FILE, MAX_SCRIPT: MAX_SCRIPT, DEFAULT_COLORS: DEFAULT_COLORS, COLORS: COLORS };
