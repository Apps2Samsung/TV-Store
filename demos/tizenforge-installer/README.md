# Demo: Android apps on a TizenForge TV, installed from TV-Store

A demo of the second kind of TV-Store plugin, [an installer on the TV](../../docs/plugins.md#an-installer-on-the-tv).
It is one Python file that runs on the TV as root and answers TV-Store's installer protocol. Behind
it stands [TizenForge](https://github.com/TizenForge), which can run Android apps on a Samsung TV.

It is not part of TV-Store (nothing of it is in the package the TV installs) and not part of
TizenForge. It is here to show how little a project that can install on the TV needs to stand
behind TV-Store, and to try Android apps from the upload page.

**It has not run on a TV.** It was written from TizenForge's documentation and source, and
`test/demo-tizenforge.test.js` runs it against stand-ins for the TV's package tool and for
TizenForge System. Expect to change things on the first real try, and tell us what.

## What it does

| You send | What happens |
|---|---|
| an `.apk` | TV-Store hands it over as it is. The demo gives it to TizenForge System, which makes a Tizen package of the Android app, signs it with the keys on the TV and installs it. |
| a `.wgt` or `.tpk` | TV-Store signs it with the certificates the TV was armed with. The demo installs it with the TV's own package tool, `pkgcmd`: no Developer Mode, no `sdbd`. |
| a removal | `pkgcmd -u`. TizenForge's own packages are never removed. |

## What the TV needs

- TizenForge set up with root: Root, System and System (Root), the Android runtime, and SSH (Root)
  with `python3` (`tizenforge setup` installs all of these).
- TV-Store 0.3.81 or newer.

## Try it

1. Copy `installer.py` to the TV and start it as root:

   ```sh
   scp installer.py root@<TV>:/tmp/
   ssh root@<TV> python3 /tmp/installer.py
   ```

   It says `TizenForge demo listens on /run/tv-store/installer.sock, takes wgt, tpk, apk`. Without
   TizenForge System on the TV it says `wgt, tpk` only.
2. In TV-Store on the TV: **Settings, Plugins**. Under **Installer on this TV** stands
   **TizenForge demo**. Open it, read what it will do, and turn it on.
3. On a phone or PC, open `http://<TV>:8077/upload`. It now takes an `.apk` too. Send one.
4. On the TV, TV-Store shows the Android app and asks. **Install on this TV** hands it to the demo.

The demo stops when the SSH session ends or the TV restarts, and TV-Store then installs the way it
did before. Nothing has to be undone.

## How it talks to TizenForge

For an `.apk` it uses System's "request of root", from
[TizenForge/system, docs/android-apps.md](https://github.com/TizenForge/system/blob/main/docs/android-apps.md#requests-of-root):

1. the APK goes to `<data>/root/<nonce>/base.apk`, mode 600 in a folder of mode 700, where
   `<data>` is `/home/owner/apps_rw/io.github.tizenforge.system/data`;
2. `<data>/install.request` is written with root as its owner, mode 644 and the Smack label
   `User::Pkg::io.github.tizenforge.system`, and renamed into place. It names the nonce, the
   path and the SHA-256 of the APK;
3. `app_launcher -s io.github.tizenforge.system` starts System, which takes the request;
4. the result is read from `<data>/install`: the phase `done` with the Tizen package id TizenForge
   gave the app, or `failed` with its reason.

That request has no question on the TV: only root can write the file. TV-Store's own question
(the sheet with Install on this TV) is the one the person answers.

TizenForge's documentation says its own tool no longer uses this request since version 0.1.0 of
that tool. The service still reads it in the source this was written from (2026-12-31).

## What is not known

- Whether TV-Store's service may connect to a socket under `/run` on a real set. TizenForge's own
  root socket is there with mode `0666` and apps reach it, so the demo does the same.
- Whether `pkgcmd -i -t wgt` takes a package under the name TV-Store gives its work file
  (`job-<number>.signed.wgt`, for a `.tpk` too).
- What `pkgcmd` answers when the TV refuses a certificate: the demo passes its error number on.
- An Android app in more than one file (splits): the demo sends one APK.
