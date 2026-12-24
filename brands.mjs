// The AI brands' home folders as data (#1785): one row per brand, so a new brand is a row here, not a field and a
// folder pattern in every file that handles homes. Kept apart from server.mjs so the tests can try it.
// engine: the brand's key in BRANDS (server.mjs) and the name of its folder under a desk's root. env: the variable
// its program reads its home from. field: the desk entry's field naming the home outright, as desks made before
// #1785 have it. defaultDir: the brand's own home, in the person's home folder, when nothing sets the variable.
import path from 'node:path';

export const BRAND_HOMES = [
  { engine: 'claude', env: 'CLAUDE_CONFIG_DIR', field: 'home', defaultDir: '.claude' },
  { engine: 'grok', env: 'GROK_HOME', field: 'grokHome', defaultDir: '.grok' },
  { engine: 'codex', env: 'CODEX_HOME', field: 'codexHome', defaultDir: '.codex' },
];
// gh's sign-ins: <root>\gh for a desk with a root, else the gh-config folder in its Claude home, as before #1785.
export const GH_HOME = { env: 'GH_CONFIG_DIR', dir: 'gh', oldDir: 'gh-config' };

const row = (engine) => BRAND_HOMES.find((b) => b.engine === engine);
export const homeField = (engine) => row(engine)?.field;
// The brand's own home when nothing sets its variable: ~/.claude, ~/.grok, ~/.codex.
export const brandDefaultHome = (engine, userHome, p = path) => p.join(userHome, row(engine).defaultDir);

// A desk's home for one brand: the folder its entry names outright (old entries keep theirs and win), else
// <root>\<brand> for a desk with a root, else '' (the brand has no home of its own on this desk).
// p: the path module, path.win32 or path.posix, so the tests try both platforms' paths on any computer.
export function homeOf(desk, engine, p = path) {
  const b = row(engine);
  if (!b || !desk) return '';
  const own = String(desk[b.field] || '').trim();
  if (own) return own;
  return desk.root ? p.join(desk.root, b.engine) : '';
}
// The folder gh keeps a desk's sign-ins in, first choice first: <root>\gh, then <Claude home>\gh-config, so a desk
// given a root keeps the gh-config it already has until <root>\gh exists. The first one that exists is used.
export function ghHomesOf(desk, p = path) {
  const claude = homeOf(desk, 'claude', p);
  return [desk?.root && p.join(desk.root, GH_HOME.dir), claude && p.join(claude, GH_HOME.oldDir)].filter(Boolean);
}
export const ghHomeOf = (desk, exists, p = path) => ghHomesOf(desk, p).find((d) => exists(d)) || '';

// The entry as Docket holds it while running: every brand's home filled in from the root where the entry names
// none, so the code that reads desk.home, desk.grokHome and desk.codexHome sees the same folders homeOf gives.
export function withHomes(desk, p = path) {
  if (!desk?.root || desk.remote) return desk;
  const out = { ...desk };
  for (const b of BRAND_HOMES) if (!String(out[b.field] || '').trim()) out[b.field] = homeOf(desk, b.engine, p);
  return out;
}
// The entry as saved in the desk list: a home that is just <root>\<brand> is left out, since the root gives it.
// An entry without a root is saved as it is.
export function compactHomes(desk, p = path) {
  if (!desk?.root) return desk;
  const out = { ...desk };
  const same = (a, b) => p.resolve(a).toLowerCase() === p.resolve(b).toLowerCase();
  for (const b of BRAND_HOMES) if (out[b.field] && same(out[b.field], p.join(desk.root, b.engine))) delete out[b.field];
  return out;
}
// Every home folder a desk uses, of any brand, for the lists of folders already taken.
export const homesOfDesk = (desk, p = path) => BRAND_HOMES.map((b) => homeOf(desk, b.engine, p)).filter(Boolean);
// The root a new desk gets: <desks root>\<desk id>. The id, not the name: the id never changes, a name can.
export const deskRootFor = (desksRoot, id, p = path) => p.join(desksRoot, id);
