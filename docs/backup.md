# Backup and restore

A firmware update or a factory reset wipes the TV, and TV-Store's own data goes with it (#146).
**Settings, Back up or restore** puts that data into one file on your phone or PC, and takes it back
afterwards:

- the pinned apps, the Settings switches, **Sign with** per app,
- the sources (independent repositories), turned on or off as they were,
- the signing certificates with their keys, the default among them, and which one each app took,
- the settings typed for apps (a server address, an API key),
- the relay with its port and its list of devices, and **Install from a browser**.

**Backing up.** The TV shows a six-digit code and the address `http://<TV IP>:8077/backup` (as a QR
code too). Open that page on a phone or PC in the same network, type the code and press **Download
the backup**. The code is good for ten minutes and for one download, stops working when the screen
with it closes, and is void after five wrong tries. The page has a box to leave the signing
certificates and the apps' settings out, for a file that may be kept anywhere; after a restore of
such a file, press **Arm TV-Store** in Apps2Samsung once.

Keep the file private: with the certificates in it, whoever has it can sign apps as you, and the
apps' settings can hold passwords. The connection to the TV is plain HTTP on your own network, as
it is when Apps2Samsung arms the TV.

**Restoring.** Install TV-Store again, open the same page and send the file under **Restore a
backup**. Nothing changes yet: the TV shows where the file came from and what it holds (the TV it
was made on, the sources by name and address, the certificates by name), and puts it back when you
press **Restore**. **Don't restore** is under the remote. TV-Store starts again afterwards.

- What the TV already has stays. Certificates, sources and pinned apps are added to those there;
  the Settings switches and the settings typed for apps become the backup's.
- A backup's sources are added without the per-source question that Send sources to TV asks, with
  the key fingerprint they had. That is why the TV asks about the file as a whole, and why only a
  file of your own should be restored.
- What TV-Store remembers per installed app (the build, the source it came from, an id of its own)
  comes back only for apps the TV has at that moment. After a reset the apps are gone, and they
  install again from the store.
- A certificate only installs on the TVs it lists. A backup from another TV says so on the
  question, and Settings shows per certificate whether it covers this TV.
- **Try the TV's own installer** is not in a backup: what that experiment learned belongs to the
  firmware it ran on.
- A backup made by a newer TV-Store than the one on the TV is refused; update TV-Store first.
- A source that the backup holds without its full address (see below) is not added. The question on
  the TV names it, and so does the result: send it to the TV again from Apps2Samsung.

**The copy Apps2Samsung keeps by itself.** A device on the LAN can also read the backup without the
signing certificates and without the apps' settings, at `http://<TV IP>:8077/backup/public`, with no
code and nobody at the TV: that is what lets Apps2Samsung keep a recent copy next to the TV's app
list. It holds the pinned apps, the Settings switches, **Sign with** per app, the sources, the relay
and **Install from a browser**. The same devices get it that get the store page (**Devices that may
connect**), by the TV's address only. Since no code guards it, a source whose address carries a key
(`?token=...`) is in it with its host only, and has to be sent to the TV again after a restore.

## For Apps2Samsung (Backup & restore)

Apps2Samsung drives the TV-Store screen, as it does to arm the TV, so its Backup & restore can
carry TV-Store's data without the code:

```js
A2SStore.backup()                      // -> { ok: true, backup: { format: 'a2s-tvstore-backup', version: 1, ... } }
A2SStore.backup({ secrets: false })    // without the certificates and the apps' settings
A2SStore.restore(backup)               // the object, or its JSON text
// -> { ok: true, restored: true, applied: { certificates, sources, userSettings } }  after Restore on the TV
// -> { ok: true, restored: false, error }                                           declined on the TV
// -> { ok: false, error }                                                           not a backup TV-Store reads
```

Without the screen (the debug attach starts TV-Store again on the TV), from any device on the LAN
that may connect:

```
GET http://<TV IP>:8077/relay          -> { ok: true, relay: {...}, backupPublic: true }   the route below exists
GET http://<TV IP>:8077/backup/public  -> 200, the backup itself, made with secrets: false
                                       -> 409 { ok: false, code: 'NO_SCREEN_STATE', error }  TV-Store was not opened yet
                                       -> 403, plain text: not one of the devices, or not by the TV's address
```

- `madeAt` is the moment the content last changed, not the moment of the request: it stays the same
  from one request to the next until a pin, a switch, a source or another part of it changes. A
  source's `lastGeneratedAt` alone does not move it.
- A source whose address carried a key has `url` cut back to `https://<host>/` and
  `urlShortened: true`. A backup with such a source is `version: 2`, every other one stays
  `version: 1`; TV-Store 0.3.41 refuses version 2 instead of adding half an address.
- The screen's part is what the TV-Store screen last handed to the service (`POST /backup/page`,
  when it starts and when one of its parts is saved), kept in the service's data folder.
- `A2SStore.restore()` takes this backup as any other; `applied.sourcesReenter` is then
  `[{ name, domain }]` for the sources that were not added.

`restore` resolves when the person at the TV has answered. Keep the object as it is;
`tizen-app/service/backup.js` has the format, and reads every part of a file again before any of it
is used. In the service: `POST /backup/make`, `/backup/offer`, `/backup/take`, `/backup/apply` and
`/backup/discard` and `/backup/page` take the page token and only come from the TV itself;
`GET /backup`, `GET /backup/public`, `POST /backup/download { code, secrets }` and
`POST /backup/restore` are for a browser on the LAN,
under the same rules as the store page (the TV's address, not another web site, the devices list).
