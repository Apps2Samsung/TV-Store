/* Walks the page to the scene's screen and measures it: loaded after the page's own script by the
 * layout test (test/layout.test.js), which reads what this leaves in #layout-result. Not a test
 * itself.
 *
 * What counts as a problem, for every element that holds text of its own:
 *   off-screen  it lies (partly) outside the 1920x1080 screen;
 *   leaves      it sticks out of a box around it that does not clip, so it runs over what is next
 *               to that box, or its own text is wider than itself;
 *   clipped     a box around it cuts it off, or it cuts its own text off, with no ellipsis;
 *   ellipsis    it ends in an ellipsis (or a clamped line) and nothing takes the focus around it,
 *               so the rest cannot be read;
 *   focus       it still ends in an ellipsis with the focus on it.
 * A list that scrolls with the focus (SCROLLS) may hold more than it shows; an app's description is
 * clamped to a set number of lines by design, and so are a card and a line of the log (BY_DESIGN).
 */
(function () {
    'use strict';
    var L = window.LAYOUT;
    if (!L) return;
    var W = 1920, H = 1080, SLACK = 1.5, TALL = 6;
    var SCROLLS = '.vscroll, .strip, .rows, .tvlist, .sbody';
    var ROWS = '.cards';   // a row of cards is as long as its cards, inside the strip that scrolls it
    // What a card shortens (its name, its line, its badges) stands in full in the Selected
    // strip above the rows while the card has the focus, and on the app's own page.
    var BY_DESIGN = '.seldesc, .sdesc, .card .nm, .card .mt, .card .badge, .hint.mono, .v.mono';
    var KEYS = { left: 37, up: 38, right: 39, down: 40, ok: 13, 'return': 10009 };
    var problems = [], seen = {}, stepsFailed = [];

    function matches(el, sel) { return (el.matches || el.webkitMatchesSelector).call(el, sel); }
    function name(el) {
        var c = typeof el.className === 'string' ? el.className.trim().replace(/\s+/g, '.') : '';
        return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (c ? '.' + c.replace(/\.(on|sel|f|dim|has)(?=\.|$)/g, '') : '');
    }
    function where(el) {
        var parts = [], n = el;
        for (var i = 0; i < 3 && n && n.id !== 'app' && n !== document.body; i++, n = n.parentNode) parts.unshift(name(n));
        return parts.join(' > ');
    }
    function textOf(el) { var t = (el.textContent || el.value || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim(); return t.length > 70 ? t.slice(0, 67) + '...' : t; }
    function report(kind, el, by, note) {
        var p = { kind: kind, where: where(el), text: textOf(el), by: Math.round(by), note: note || '' }, k = p.kind + '|' + p.where + '|' + p.text + '|' + p.note;
        if (!seen[k]) { seen[k] = true; problems.push(p); }
    }
    function shown(el) {
        if (!el.getClientRects().length) return false;
        var r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && window.getComputedStyle(el).visibility !== 'hidden';
    }
    function holdsText(el) {
        if (el.tagName === 'INPUT') return true;
        for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3 && /\S/.test(n.nodeValue)) return true;
        return false;
    }
    function clips(cs) { return cs.overflowX !== 'visible' || cs.overflowY !== 'visible'; }
    // How far the element's content is wider or taller than the element: 0 when it fits.
    // Up and down there is more slack (TALL): a line's letters and an inline badge's padding reach a
    // few pixels out of a tight line box, which is no text that does not fit.
    function over(el) { var w = el.scrollWidth - el.clientWidth, h = el.scrollHeight - el.clientHeight; return Math.max(w > SLACK ? w : 0, h > TALL ? h : 0); }
    // A line that ends in an ellipsis by less than a pixel: the browser rounds the two widths above
    // to the same number and still draws the three dots. Its text is measured by itself.
    function dotted(el, cs) {
        if (cs.textOverflow !== 'ellipsis' || cs.whiteSpace !== 'nowrap' || cs.overflowX === 'visible' || cs.display === 'inline') return 0;
        var range = document.createRange(); range.selectNodeContents(el);
        var by = range.getBoundingClientRect().width - (el.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth));
        return by > 0.1 ? Math.max(by, 1) : 0;
    }
    function shortened(el, cs) { return (cs.textOverflow === 'ellipsis' && cs.whiteSpace === 'nowrap') || (cs.webkitLineClamp && cs.webkitLineClamp !== 'none'); }
    function focusable(el) { for (var n = el; n && n.nodeType === 1; n = n.parentNode) if (n.classList.contains('f') && !n.disabled) return n; return null; }
    // The way out of a box that cuts its content short: fine by design, fine with the focus, or a problem.
    function cut(el, cs, by, focused) {
        if (matches(el, BY_DESIGN)) return;
        if (!shortened(el, cs)) return report('clipped', el, by);
        if (focused) return report('focus', el, by);
        if (!focusable(el)) report('ellipsis', el, by);
    }

    // Every text under root. focused: root has the focus, so nothing in it may be shortened.
    function measure(root, focused) {
        var all = root.querySelectorAll('*');
        for (var i = 0; i < all.length; i++) {
            var el = all[i];
            if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !holdsText(el) || !shown(el)) continue;
            var cs = window.getComputedStyle(el), r = el.getBoundingClientRect(), inline = cs.display === 'inline';
            // A word in a line (a link, a name) is measured without the room around it for its focus ring.
            if (inline) r = { left: r.left + parseFloat(cs.paddingLeft), right: r.right - parseFloat(cs.paddingRight), top: r.top + parseFloat(cs.paddingTop), bottom: r.bottom - parseFloat(cs.paddingBottom) };
            var much = inline ? 0 : over(el) || dotted(el, cs);
            if (much) {
                if (clips(cs)) cut(el, cs, much, focused);
                else report('leaves', el, much, 'its own text');
            }
            var scrolls = false, stop = false;
            for (var a = el.parentNode; a && a.nodeType === 1 && a !== document.body && !stop; a = a.parentNode) {
                if (matches(a, SCROLLS)) { scrolls = true; break; }
                var as = window.getComputedStyle(a);
                if (as.display === 'inline' || as.display === 'contents' || matches(a, ROWS)) continue;
                var ar = a.getBoundingClientRect();
                var wide = Math.max(ar.left - r.left, r.right - ar.right), tall = Math.max(ar.top - r.top, r.bottom - ar.bottom);
                var out = Math.max(wide > SLACK ? wide : 0, tall > TALL ? tall : 0);
                if (!out) continue;
                stop = true;
                if (!clips(as)) report('leaves', el, out, name(a));
                else if (!matches(a, BY_DESIGN)) {
                    if (!shortened(a, as)) report('clipped', el, out, name(a));
                    else if (focused) report('focus', a, out);
                    else if (!focusable(a)) report('ellipsis', a, out);
                }
            }
            if (!scrolls && !stop) {
                var off = Math.max(-r.left, r.right - W, -r.top, r.bottom - H);
                if (off > SLACK) report('off-screen', el, off);
            }
        }
    }

    function scope() {
        var pop = document.getElementById('pop'), sheet = document.getElementById('sheet');
        return /\bon\b/.test(pop.className) ? pop : /\bon\b/.test(sheet.className) ? sheet : document.getElementById('app');
    }
    // The focus on every element that takes it, one after another: what was shortened has to show
    // in full then, and what opens up must not push anything off the screen.
    function sweep() {
        var root = scope(), list = Array.prototype.slice.call(root.querySelectorAll('.f')).filter(function (el) { return !el.disabled && el.offsetParent !== null; });
        list.forEach(function (el) {
            try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
            measure(el, true);
            if (holdsText(el)) { var cs = window.getComputedStyle(el); if (cs.display !== 'inline' && clips(cs) && (over(el) || dotted(el, cs)) && !matches(el, BY_DESIGN)) report('focus', el, over(el) || dotted(el, cs)); }
            if (root.id !== 'app') measure(root, false);
        });
        return list.length;
    }

    function key(code) { var e = document.createEvent('Event'); e.initEvent('keydown', true, true); e.keyCode = code; document.dispatchEvent(e); }
    function run(step) {
        var i = step.indexOf(':'), what = step.slice(0, i), arg = step.slice(i + 1);
        if (what === 'wait') return parseInt(arg, 10);
        if (what === 'key') key(KEYS[arg]);
        else if (what === 'run') window.LAYOUT_RUN[arg]();
        else if (what === 'type') { var s = document.getElementById('search'); s.value = arg; var e = document.createEvent('Event'); e.initEvent('input', true, true); s.dispatchEvent(e); }
        else if (what === 'click') { var el = document.querySelector(arg); if (el) el.click(); else stepsFailed.push(step); }
        else if (what === 'focus') { var on = document.activeElement, want = document.querySelector(arg); if (!want || on !== want) stepsFailed.push(step + ' (the focus is on ' + (on ? on.getAttribute('data-k') || on.id || on.tagName : 'nothing') + ')'); return 0; }
        else if (what === 'see') { if (!document.querySelector(arg)) stepsFailed.push(step); return 0; }
        return 400;
    }
    function finish() {
        if (L.params.shot) return;
        var focusables = 0;
        try { measure(document.getElementById('app'), false); focusables = sweep(); }
        catch (e) { stepsFailed.push('measuring threw: ' + (e && e.stack || e)); }
        var out = document.createElement('pre');
        out.id = 'layout-result'; out.style.display = 'none';
        out.textContent = encodeURIComponent(JSON.stringify({ scene: L.name, problems: problems, stepsFailed: stepsFailed, focusables: focusables }));
        document.body.appendChild(out);
    }
    var steps = L.scene.steps.slice();
    function next() {
        if (!steps.length) return setTimeout(finish, 800);
        setTimeout(next, run(steps.shift()));
    }
    // The page starts its service and reads its catalog first.
    setTimeout(next, 4000);
})();
