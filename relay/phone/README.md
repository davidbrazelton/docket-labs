# Docket's phone app

Docket on a phone (#1794): a static, installable page at `https://phone.docket.center`. A phone opens it from the QR
code under ☰ > Desks > Remote Desks > Phones > **Add a phone** on the computer with the desks, then reaches that
computer through the Docket relay (`relay.docket.center`) on the encrypted phone channel (#1793). How people use it is
in the main README under "Docket on a phone".

- `channel.mjs`: the phone channel, both ends (WebCrypto only). The computer's side imports it too (`phone.mjs`).
- `app.mjs`: the app: pairing, the connection, Waiting on you, Sessions, a session's chat, New.
- `index.html`: the page and its look (Docket's colors, light and dark).
- `sw.js`, `manifest.webmanifest`, `icon-*.png`: what makes it open at once and install as an app.
- `_headers`: the page may run only its own scripts, talk only to the relay, and never be shown inside another site.
- `wrangler.toml`, `.assetsignore`: how it is served (a Cloudflare Worker with these files as static assets).

**What it keeps on the phone:** its own key (made on the phone, not extractable, in IndexedDB), the computer it is
paired with (the relay room and the computer's public key), and the name it gave. Nothing about the sessions.

**Why it is hosted rather than served by the computer:** the phone has no way into the computer except the relay, and
an installed app needs an HTTPS address of its own. The page holds no secret; what it shows comes from the computer,
encrypted end to end. Whoever can change these files could change what the page does, so only Docket's maintainers
deploy it, from this folder on master.

## Trying it on this computer

1. Start the relay's stand-in: `node relay/desks/local.mjs 4590`.
2. Serve this folder on another port (any static server, for example `npx http-server relay/phone -p 4690 -c-1`).
3. Start a Docket test copy with `PORTAL_RELAY_URL=http://localhost:4590` and
   `PORTAL_PHONE_APP=http://localhost:4690/?relay=http://localhost:4590`, turn on Reach from anywhere there, and open
   Add a phone. The link under the code opens the app against the stand-in (`?relay=` is honored only on localhost).
4. A phone-sized browser window (390 px wide) shows it as a phone does.

## Deploying (once, and after any change to this folder)

Needs the Cloudflare account that has the `docket.center` zone (the same one as the relay), signed in with
`npx wrangler login`.

1. From this folder: `npx wrangler deploy`. It makes the `docket-phone` Worker and the custom domain
   `phone.docket.center` (its DNS record and certificate are added by themselves).
2. Check it: `https://phone.docket.center` shows "Pair this phone with your computer", and its response headers carry
   the `Content-Security-Policy` from `_headers`.

The address stays `https://phone.docket.center` (`PHONE_APP_URL` in `phone.mjs`): every QR code a computer shows points
there. After a change, bump `CACHE` in `sw.js` so installed copies drop the old files.
