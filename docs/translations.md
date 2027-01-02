# TV-Store in your language

TV-Store is written in English. Every other language is one file in this repository,
`lang/<code>.json`, with the English text on the left and the translation on the right:

```json
{
  "language": "es",
  "name": "Español",
  "texts": {
    "Cancel": "Cancelar",
    "Back to the store": "Volver a la tienda",
    "Update to v{0}": "Actualizar a v{0}"
  }
}
```

A TV shows the language of its own menus when there is a file for it, and English for every text
the file does not have. So a language can start small and grow, and a half-done file never breaks
a screen: it only leaves English in it.

## Translating

1. Copy `lang/es.json` to `lang/<code>.json` for a new language (`fr`, `de`, `nl`: the two or three
   letters of the language, without a country), or open the one that is there.
2. Set `language` to that code and `name` to what the language calls itself.
3. Translate the right-hand side. Leave the left-hand side exactly as it is: it is the key, and it
   has to match the text in TV-Store letter for letter, down to the `’` and the `…`.
4. Open a pull request with only that file.

Some rules, all of them checked by `test/lang-files.test.js`:

- **`{0}`, `{1}` are values** TV-Store fills in: a version, an app's name, a number. Keep each one
  in the translation, wherever your language wants it. `"Installing {0}"` may become
  `"{0} wird installiert"`.
- **Plain text only.** A translation with `<` or `>` in it is dropped.
- **Do not translate** `OK`, `RETURN`, `TV-Store`, `Apps2Samsung`, `Tizen`, or what a button is
  called in another program unless that program is translated too.
- **A key that is no longer in TV-Store fails the test**, with the key. That happens when the
  English text was reworded: find the new text in `tizen-app/js/app.js` and move the translation
  to it.

The test ends with a count per language: how many of the texts TV-Store can show are translated.
What a catalog says about an app (its name, its description) is the catalog's, not TV-Store's, and
is not translated here.

To see a file on a screen without a TV, run the tests: `test/localization.test.js` walks the real
page in Spanish. On a TV, set the TV's menu language and open TV-Store, or pick the language in
TV-Store's Settings (**Language**, the first row: it opens a page with Same as the TV, English and
every language this TV has a file for, each on a line of its own).

**A translation may be longer than the English.** The screen is 1920x1080 in every language, so a
button wraps to a second line, and a chip, a badge or a pill that runs out of room ends in an
ellipsis and shows in full when the remote is on it. `test/layout.test.js` opens every screen in a
real browser, in each language file and in a made-up language that is longer than English, and
fails when a text leaves the screen or is cut off with no way to read it. With
`node test/layout.test.js --lang=es --shots=pictures` it saves a picture of every screen in your
language, which is the quickest way to look a translation over.

## A text that is not in the file yet

Only texts that go through `tr()`, `tt()` or `th()` in `tizen-app/js/app.js` can be translated. A text that is still
written straight into the page shows in English in every language. Making one translatable is a
change to TV-Store itself:

```js
'<button ...>Remove</button>'                      // before
'<button ...>' + tt('Remove') + '</button>'        // after: tt() translates and escapes for HTML

esc('Removing ' + t.name + ' from this TV…')       // before: a sentence built from pieces
tt('Removing {0} from this TV…', t.name)           // after: one text with a value
```

`tr()` returns plain text, for where the text is escaped later or set as `textContent`; `tt()` is
`esc(tr(...))`. A sentence is one text with values, never pieces glued together: another language
puts the words in another order. Ids, actions, addresses and what comes from the catalog never go
through either.

## How a file reaches a TV

A corrected word must not need a new TV-Store. So a language file travels like the catalog does:

1. **Published.** The catalog workflow takes `lang/*.json` from this repository's `main`, adds
   `"generatedAt"` (the time of that run), signs each file with the catalog key and publishes it as
   `https://apps2samsung.com/catalog/lang/<code>.json.signed`: line 1 the base64 RSA-SHA256
   signature, then the JSON, byte for byte. The same envelope as `resolved.json.signed`.
2. **Checked on the TV.** The service (`tizen-app/service/lang.js`) fetches that file when the page
   asks for its language, and takes it only when the signature matches the catalog key, the file
   says it is that language, and it is not older than the one the TV has. A TV's Node cannot
   validate today's HTTPS chains, which is why the content is signed and the connection is not
   trusted; see [How it works](how-it-works.md).
3. **Kept.** The file is kept on the TV as it came and checked again each time it is read, so the
   next start needs no network. The page keeps the texts in its own storage as well, and is in the
   TV's language from its first screen.
4. **Bundled.** Each TV-Store release carries the files as they were that day
   (`scripts/bundle-service.js` puts them into the service). That is what a fresh install shows
   before anything was fetched, and what a TV without a network keeps showing.

The page asks the service again with every catalog refresh (ten minutes), so a merged translation
shows on an open TV-Store within the hour without anybody closing it.

The service answers `GET /lang/<code>` with
`{ ok, language, name, texts, stamp, from: "published" | "kept" | "bundled" | "none", checking }`.
`A2S_LANG_URL` points a test at another place; empty turns the fetch off.
