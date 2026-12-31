# updates.docket.center

Docket's signed update files (#1438), for installs that cannot reach GitHub. What Docket does with them is in the main
README under "Updates without GitHub".

- `paths.mjs`: everything the server decides (its paths, who may read the private copy's files). Tested by
  `test/update-publish.test.mjs` from the repo root.
- `src/index.js`: the Cloudflare Worker, serving the files from the R2 bucket `docket-updates`.
- `local.mjs`: the same server on this computer, serving a folder, for the tests and for trying a Docket test copy
  against it (`PORTAL_UPDATES_URL=http://localhost:<port>`).

## What it can and cannot do

- **It is trusted for nothing but being there.** Every file is signed by the publish (`publish/bundle.mjs`, with the
  Actions secret `UPDATE_SIGNING_KEY`), and Docket checks the signature against the public key in `signed-update.mjs`
  before it uses anything. Someone who took over the server or the bucket could stop updates, not change them.
- **The private copy is not open.** `/v1/private/*` needs a per-install token. An install asks for one once, while
  GitHub still works: `POST /v1/register` with its GitHub sign-in, which the Worker checks with GitHub (can it read
  `PRIVATE_REPO`?) and does not keep. A token is `<id>.<HMAC of id>` under the secret `TOKEN_KEY`, so nothing is stored
  per install; to turn one install away, add its id (the part before the dot, in its `data\update-token.txt`) to the
  secret `REVOKED` (comma-separated). Changing `TOKEN_KEY` turns every token away; installs then get new ones the next
  time they reach GitHub.
- **It keeps no logs of its own.**

## Paths

```
GET  /v1/local/latest.json, /v1/labs/latest.json         a public copy's signed manifest (open)
GET  /v1/<copy>/docket-<commit>.bundle                   the git bundle it names
GET  /v1/private/...                                     the same for the private repo, with Authorization: Bearer <token>
GET  /v1/git/latest.json, /v1/git/PortableGit-...7z.exe   Docket's own Git, signed, for a computer with no Git and no GitHub
POST /v1/register                                        Authorization: Bearer <GitHub token> -> { token, id }
```

## Set it up (once)

Needs the maintainer's Cloudflare sign-in (the account that has `docket.center`, as for `relay/desks`).

1. Turn on R2 for the account (Cloudflare dashboard > R2), then make the bucket: `npx wrangler r2 bucket create docket-updates`.
2. From this folder: `npx wrangler login`, then the secrets:
   `npx wrangler secret put TOKEN_KEY` (any long random text, e.g. from `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
   and `npx wrangler secret put PRIVATE_REPO` (the private repo, owner/name).
3. Deploy: `npx wrangler deploy`. Wrangler adds the custom domain `updates.docket.center` with its DNS record and certificate.
4. In the repo's Settings > Secrets and variables > Actions, add `UPDATE_SIGNING_KEY` (the private key, PEM), and
   `CLOUDFLARE_API_TOKEN` (a token with "Workers R2 Storage: Edit") and `CLOUDFLARE_ACCOUNT_ID`.
5. Run Actions > Signed updates > Run workflow once: it uploads the private copy's bundle and Docket's own Git. The
   public copies' bundles go up with their next publish.
6. Check it: `curl https://updates.docket.center/v1/local/latest.json` shows a signed manifest (after a publish), and
   `curl -I https://updates.docket.center/v1/private/latest.json` answers 401.

## Try it on this computer

```
node publish/bundle.mjs --copy private --ref HEAD --out ../updates-test --key-file <test key.pem>
TOKEN_KEY=test PRIVATE_REPO=<owner/name> node relay/updates/local.mjs 4495 ../updates-test
```

then start a test copy with `PORTAL_UPDATES_URL=http://localhost:4495` and `PORTAL_UPDATE_KEY=<test key's public half, PEM>`.
