// updates.docket.center on this computer (#1438): the same rules as the Cloudflare Worker (paths.mjs), serving the
// files of a folder laid out as the bucket is (v1/<copy>/...), for the tests and for trying a Docket test copy against
// it. Run: node relay/updates/local.mjs <port> <folder>   (TOKEN_KEY and PRIVATE_REPO from the environment, as the
// Worker's secrets) then start the test copy with PORTAL_UPDATES_URL=http://localhost:<port>
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { answer } from './paths.mjs';

export function startUpdates({ port = 0, dir, env = {}, fetchFn = fetch, host = '127.0.0.1' }) {
  const seen = []; // each request, for the tests: { method, path, auth }
  const server = http.createServer(async (req, res) => {
    seen.push({ method: req.method, path: req.url, auth: !!req.headers.authorization });
    const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers });
    const r = await answer(request, env, async (key) => {
      try { const body = fs.readFileSync(path.join(dir, ...key.split('/'))); return { body, size: body.length }; } catch { return null; }
    }, fetchFn);
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve({
    port: server.address().port, seen,
    close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections?.(); }),
  })));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [port, dir] = process.argv.slice(2);
  if (!dir) { console.error('node relay/updates/local.mjs <port> <folder>'); process.exit(1); }
  const s = await startUpdates({ port: Number(port), dir: path.resolve(dir), env: { TOKEN_KEY: process.env.TOKEN_KEY, PRIVATE_REPO: process.env.PRIVATE_REPO, REVOKED: process.env.REVOKED } });
  console.log(`Docket updates stand-in on http://127.0.0.1:${s.port}, serving ${path.resolve(dir)}`);
}
