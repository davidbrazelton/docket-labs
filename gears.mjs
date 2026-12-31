// Shift mode's gears: for each brand, its models from cheapest to most capable. A Shift session starts on a
// gear and changes model with the shift_gear tool; every brand's engine can change model mid-session (setModel).
// The Codex and Grok names are the ones their programs listed on 2026-12-13 (Codex's models_cache.json in a Codex
// home, `grok models`); when OpenAI or xAI rename a model, change it here. Codex's are ordered by OpenAI's list price
// (pricing.json). Grok offers only grok-4.7 now (grok-4.7-build-fast is refused as an unknown model), so it has one gear.
export const GEARS = {
  claude: [
    { id: 'claude-haiku-5-5', name: 'Haiku 5.5', key: 'haiku' },
    { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', key: 'sonnet' },
    { id: 'claude-opus-5-5', name: 'Opus 5.5', key: 'opus' },
  ],
  codex: [
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', key: 'luna' },
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', key: 'sol' },
    { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', key: 'astra' },
  ],
  grok: [
    { id: 'grok-4.7', name: 'Grok 4.7', key: 'full' },
  ],
};
// The gears as this computer uses them: GEARS with the overrides chosen on a new-model card (#1625, model-lists.mjs
// applyOffer): { <brand>: { replace: { <gear key>: { id, name } }, top: { id, name, key } } }. A replaced gear keeps
// its key and place; a top gear goes above the others. The lists are made once per change, so a gear stays the same
// object between calls (usableGear and the shift tool compare them).
let overrides = {}, made = {};
export function setGearOverrides(v) { overrides = v && typeof v === 'object' ? v : {}; made = {}; }
export const gearOverrides = () => overrides;
export function withOverrides(base, o) {
  if (!o) return base;
  const list = base.map((g) => (o.replace?.[g.key]?.id ? { ...g, id: o.replace[g.key].id, name: o.replace[g.key].name || o.replace[g.key].id, builtIn: g.id } : g));
  if (o.top?.id && !list.some((g) => g.id === o.top.id)) list.push({ id: o.top.id, name: o.top.name || o.top.id, key: list.some((g) => g.key === o.top.key) || !o.top.key ? o.top.id : o.top.key, added: true });
  return list;
}
// An unknown brand counts as Claude, as everywhere in Docket.
export const gearsOf = (brand) => { const b = GEARS[brand] ? brand : 'claude'; return (made[b] ||= withOverrides(GEARS[b], overrides[b])); };
// A gear of that brand, by its model id or its key (haiku, luna, fast...); undefined if it has none by that name.
export const findGear = (brand, name) => gearsOf(brand).find((g) => g.id === name || g.key === name);
// The gear a new Shift session starts on: the one asked for (start_session's start_gear), else the company's start
// gear for that brand (startGear in clients.local.json), else the top one (#635). Lower gears cannot be trusted to
// decide when to shift up (learned several times), so it is better to spend up front on the top gear, which then
// hands cheaper gears only work it has already worked out.
export const topGearOf = (brand) => gearsOf(brand).at(-1);
export const startGearOf = (brand, asked, companyStart) => findGear(brand, asked) || findGear(brand, companyStart) || topGearOf(brand);
// The gear a child session started by another session starts on: its parent's current model, as a gear of the
// child's brand. Same brand, the same gear; another brand, the gear at the same height counted from the top, so a
// parent on its top gear starts the child on the child's top gear. undefined when the parent's model is no gear
// (the account default), and the child then starts on its company's start gear.
export function parentGear(childBrand, parentBrand, parentModel) {
  const own = findGear(childBrand, parentModel);
  if (own) return own.id;
  const pg = gearsOf(parentBrand), i = pg.findIndex((g) => g.id === parentModel);
  if (i < 0) return undefined;
  const cg = gearsOf(childBrand);
  return cg[Math.max(0, cg.length - (pg.length - i))].id;
}
// A lower gear the parent chose (start_session's start_gear, #801): the gear a Shift child is held on, or null.
// gearBy: 'parent' on the child's record when its parent picked a start gear below the top; the hold ends when the
// child is on its top gear (a parent's raise also clears gearBy). The child never picks or raises its own gear
// (#635): while held it stays there, Docket does not raise it on a first edit, and its parent checks its result harder.
export function parentHeldGear({ settings, brand, gear, gearBy }) {
  if (gearBy !== 'parent' || settings?.model !== 'shift') return null;
  const g = findGear(brand, gear);
  return g && g.id !== topGearOf(brand).id ? g : null;
}
// Whether a start gear a parent asked for is below the top one, so the child is marked gearBy 'parent'.
export const belowTop = (brand, name) => { const g = findGear(brand, name); return !!g && g.id !== topGearOf(brand).id; };
// The settings a session runs with: a new one given no model is in Shift; one picked up again (resumed, or with saved
// settings) keeps its saved model, the account default ('') included. asked: what was sent, already cleaned.
// mode: the permission mode when neither gives one, the desk's default (deskMode).
export function sessionSettings(saved, asked = {}, resumed = false, mode = 'bypassPermissions') {
  return { permissionMode: mode, model: !resumed && !saved ? 'shift' : '', effort: '', ...saved, ...asked };
}
// The permission mode a session gets when none is asked for (a child of a Bypass or Plan parent, autopilot runs,
// schedules): the brand's own default, Auto for Claude (#1816) unless the person chose to keep Bypass on that desk (the
// card a hook block leaves, #1220, or Bypass picked in the menu), and Bypass for Codex and Grok, which have no Auto. The
// page keeps its own copy of the same default.
export const deskMode = ({ brand = 'claude', kept }) => brand === 'claude' && !kept ? 'auto' : 'bypassPermissions';
// The gear a session has when it is made: its saved one, else for a Shift session its start gear, else none. A saved
// gear its brand no longer has (a retired model) gives way to the start gear.
export const firstGear = ({ settings, brand, saved, asked, companyStart }) => findGear(brand, saved)?.id || (settings?.model === 'shift' ? startGearOf(brand, asked, companyStart).id : null);
// A parent raising its child's gear with send_to_session. rec: the child's record (reportsTo, settings, engine,
// gear); companyStart: its company's start gear for its brand, for one with no gear saved. Returns { refused } (the
// message is not sent), { ignored } (sent, gear left alone: a model the user chose), or { from, gear, same }.
export function raiseGear({ callerId, rec, to, companyStart }) {
  if (!rec || rec.reportsTo !== callerId) return { refused: 'it is not a session you started (only your own child sessions can be raised)' };
  if (rec.settings?.model !== 'shift') return { ignored: 'it is not in Shift mode (its model is chosen by the user), so its gear was left as it is' };
  const gears = gearsOf(rec.engine), gear = findGear(rec.engine, to);
  if (!gear) return { refused: `${to} is not one of its gears: ${gears.map((g) => g.key).join(', ')}` };
  const from = findGear(rec.engine, rec.gear) || startGearOf(rec.engine, null, companyStart);
  if (gears.indexOf(gear) < gears.indexOf(from)) return { refused: `it is on ${from.name}, above ${gear.name}, and a parent can only raise a child's gear` };
  return { from, gear, same: from.id === gear.id };
}
// A company's start gears as saved: { brand: key } for the brands with a gear of that key.
export function cleanStartGear(v) {
  const out = {};
  for (const [brand, key] of Object.entries(v && typeof v === 'object' ? v : {})) if (GEARS[brand] && gearsOf(brand).some((g) => g.key === key)) out[brand] = key;
  return out;
}
