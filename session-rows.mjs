// A desk's saved sessions as the SDK's listSessions({}) gives them, without reading every conversation file each time (#1601).
// listSessions reads the start and end of every .jsonl in the Claude home: a second or more on a desk with hundreds of them,
// most of it blocking the event loop. Here each file's entry is kept, keyed by its path, until the file's size or modified
// time changes, or the custom-title.json beside it (where a rename can go), and only those files are read again, one by one
// with getSessionInfo, which gives the same entry for one file. The SDK's own listing is used instead (and its answer kept)
// on the first build, when many files changed at once, when one session id has files in two project folders (the list keeps
// the newer, getSessionInfo the first it finds), and while any conversation says it continued in another (the list hides it
// once that one exists, so its entry depends on a second file). Run with CLAUDE_CONFIG_DIR set to the home, like listSessions.
import fs from 'node:fs';
import path from 'node:path';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TAIL = 65536; // as much of the end as the SDK reads
const CONTINUED = '"type":"continued-in"';
export const REREAD_MAX = 40; // more changed files than this: one full listing is quicker

// Every conversation file in the home's projects folder: file -> { id, sig }. The same files listSessions looks at.
export async function conversationFiles(home) {
  const dir = path.join(home, 'projects'), out = new Map();
  let projects = [];
  try { projects = (await fs.promises.readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)); } catch { return out; }
  await Promise.all(projects.map(async (p) => {
    let names = [];
    try { names = await fs.promises.readdir(p); } catch { return; }
    await Promise.all(names.map(async (n) => {
      const id = n.endsWith('.jsonl') ? n.slice(0, -6) : '';
      if (!UUID.test(id)) return;
      const f = path.join(p, n);
      let st; try { st = await fs.promises.stat(f); } catch { return; }
      let title = 0; try { title = (await fs.promises.stat(path.join(p, id, 'custom-title.json'))).mtimeMs; } catch {}
      out.set(f, { id, sig: `${st.size}:${st.mtimeMs}:${title}` });
    }));
  }));
  return out;
}

async function continued(file) {
  try {
    const h = await fs.promises.open(file, 'r');
    try {
      const { size } = await h.stat();
      const len = Math.min(size, TAIL), buf = Buffer.alloc(len);
      await h.read(buf, 0, len, size - len);
      return buf.toString('utf8').includes(CONTINUED);
    } finally { await h.close(); }
  } catch { return false; }
}

// listSessions' own order: newest first, then by id.
const order = (a, b) => b.lastModified !== a.lastModified ? b.lastModified - a.lastModified : b.sessionId < a.sessionId ? -1 : b.sessionId > a.sessionId ? 1 : 0;

// sdk: { listSessions, getSessionInfo }. Returns rows(key, home), kept entries per key (a desk's id).
export function savedSessionList(sdk) {
  const kept = new Map(); // key -> Map(file -> { sig, row, continued })
  async function full(key, files) {
    const rows = await sdk.listSessions({});
    const byId = new Map(rows.map((r) => [r.sessionId, r]));
    const count = new Map();
    for (const { id } of files.values()) count.set(id, (count.get(id) || 0) + 1);
    const next = new Map();
    await Promise.all([...files].map(async ([f, { id, sig }]) => {
      // a session id in two folders is read again next time, so its row is never taken from the wrong file
      next.set(f, { sig: count.get(id) > 1 ? null : sig, row: byId.get(id) || null, continued: await continued(f) });
    }));
    kept.set(key, next);
    return rows;
  }
  return async function rows(key, home) {
    const files = await conversationFiles(home);
    const old = kept.get(key);
    if (!old) return full(key, files);
    const changed = [...files].filter(([f, { sig }]) => old.get(f)?.sig !== sig);
    const ids = new Set(), twice = new Set();
    for (const { id } of files.values()) (ids.has(id) ? twice : ids).add(id);
    if (changed.length > REREAD_MAX || twice.size || [...files.keys()].some((f) => old.get(f)?.continued)) return full(key, files);
    const next = new Map();
    for (const [f, { sig }] of files) if (old.get(f)?.sig === sig) next.set(f, old.get(f));
    for (const [f, { id, sig }] of changed) next.set(f, { sig, row: (await sdk.getSessionInfo(id)) || null, continued: await continued(f) });
    if (changed.some(([f]) => next.get(f).continued)) return full(key, files);
    kept.set(key, next);
    return [...next.values()].map((e) => e.row).filter(Boolean).sort(order);
  };
}
