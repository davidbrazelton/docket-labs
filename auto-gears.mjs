// The gears a session in Auto can run on (#1718). Claude Code runs Auto mode on some models only, and a session moved
// onto another one drops to Ask before acting by itself, with no error: its set_model leaves Auto for "default" and only
// a status message says so. So Shift keeps a session in Auto on the gears that run it, and the app shows the mode
// Claude Code reports (server.mjs syncMode).
import { baseId, listedModel } from './model-lists.mjs';

// Claude Code's rule as of 2.1.303 (its ID check), for a desk whose model list does not say: no Auto on models older
// than Opus 4.6, and on a desk that reaches Claude through Bedrock, Vertex or a gateway (thirdParty) none on Opus 4.6,
// Sonnet 4.6 or any Haiku but 5.5. Ids are read as baseId reads them: us.anthropic.claude-sonnet-4-6-v1[1m] is Sonnet 4.6.
// Opus 4 and Sonnet 4 read as claude-opus-4 and claude-sonnet-4 when written with their date (claude-opus-4-20250514).
const OLDER = ['claude-opus-4', 'claude-opus-4-0', 'claude-sonnet-4', 'claude-sonnet-4-0', 'claude-opus-4-1', 'claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-opus-4-5'];
export function autoRule(id, { thirdParty = false } = {}) {
  const m = baseId(String(id || '').toLowerCase());
  if (m.includes('claude-3-') || OLDER.includes(m)) return false;
  return !(thirdParty && (m === 'claude-opus-4-6' || m === 'claude-sonnet-4-6' || (m.includes('haiku') && m !== 'claude-haiku-5-5')));
}

// Whether a model runs in Auto on a desk: what its fetched list says (Claude Code's supportsAutoMode, kept as auto by
// model-lists.mjs claudeList), else the rule above. entry: the desk's Claude list, or null.
export function runsAuto(entry, id, opts) {
  const m = listedModel(entry, id);
  if (m?.noAuto) return false; // a list saved by v1.371.1, until it is fetched again
  return typeof m?.auto === 'boolean' ? m.auto : autoRule(id, opts);
}

// The gears a session in this mode can use, cheapest first: in Auto those that run it (runs: gear => boolean), in any
// other mode all of them. When none runs Auto, all of them: Auto can't be kept anywhere, so Shift is not held back.
export function modeGears(gears, mode, runs) {
  if (mode !== 'auto') return gears;
  const ok = gears.filter(runs);
  return ok.length ? ok : gears;
}

// The gear a session in this mode runs on for the one wanted: that one when it can, else the nearest one above it that
// runs Auto, else the highest that does (the wanted one is the top gear, or not among these gears).
export function modeGear(gears, mode, runs, gear) {
  if (!gear || mode !== 'auto' || runs(gear)) return gear;
  const ok = modeGears(gears, mode, runs), i = gears.indexOf(gear);
  return (i >= 0 && gears.slice(i + 1).find((g) => ok.includes(g))) || ok.at(-1) || gear;
}
