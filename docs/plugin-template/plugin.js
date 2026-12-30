// A plugin's own code, optional. Without it the space is the card, your words and your apps.
// To use it: put this file at an https address and add  "script": "https://.../plugin.js"
// (and, if you like,  "view": { "height": 240 } ) to plugin.json.
//
// It runs in a closed frame inside your space on the TV. It can draw in that frame, hear the
// remote, and ask TV-Store to open the page of one of your apps. It cannot reach the network,
// install anything, or touch the rest of TV-Store. It starts anew whenever the store's page is
// written again, so keep nothing that must last.

var apps = [];
var at = 0;

function draw() {
  var html = '';
  for (var i = 0; i < apps.length; i++) {
    html += '<div style="padding:10px 14px;margin:4px 0;border-radius:8px;' +
      (i === at ? 'background:rgba(255,255,255,.14)' : '') + '">' +
      escapeText(apps[i].name) + (apps[i].installed ? ' (on this TV)' : '') + '</div>';
  }
  document.body.innerHTML = html || '<div style="padding:10px 14px">No apps yet.</div>';
}

// Names come from the catalog: show them as text, never as markup.
function escapeText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

TVStore.on('init', function (m) {
  // m.plugin  { id, name, colors }
  // m.apps    [{ key, name, description, installed, update }]
  // m.runtime { packageId, installed, version } or null
  // m.tv      { tizen }
  apps = m.apps || [];
  document.body.style.cssText = 'margin:0;font:24px sans-serif;color:' + m.plugin.colors.text;
  draw();
});

// The remote comes in with OK on the frame and goes out with RETURN.
TVStore.on('key', function (m) {
  if (m.key === 'down' && at < apps.length - 1) at++;
  else if (m.key === 'up' && at > 0) at--;
  else if (m.key === 'up') return TVStore.leave();          // above the first row: back to the store
  else if (m.key === 'enter' && apps[at]) return TVStore.open(apps[at].key);   // the app's page; Install stays with the person
  draw();
});
