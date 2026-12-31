// Scheduled tasks for the portal: on a schedule, run a saved prompt as a normal session, park it as a ready-to-send draft
// (a reminder), or run a confirmed command and park its output (a script) (#1721, schedule-kinds.mjs); and catch up a run that was missed while the portal was not running
// (or the computer was asleep). Missed runs are caught up once, not once per miss.
import fs from 'node:fs';
import path from 'node:path';
import { createSaver } from './safe-write.mjs';
import { withKind, kindRefusal, scriptTimeout, escalates, scriptDraft, skipDate, skipMarker } from './schedule-kinds.mjs';

// ---------- cron: "minute hour day-of-month month day-of-week", local time ----------
const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
function parseField(text, [lo, hi]) {
  const out = new Set();
  for (const part of text.split(',')) {
    const [range, stepText] = part.split('/');
    const step = stepText ? Number(stepText) : 1;
    let [a, b] = range === '*' ? [lo, hi] : range.split('-').map(Number);
    if (b === undefined) b = stepText ? hi : a;
    if (![a, b, step].every(Number.isInteger) || step < 1 || a < lo || b > hi) throw new Error(`Bad schedule part "${part}"`);
    for (let v = a; v <= b; v += step) out.add(v === 7 && hi === 6 ? 0 : v);
  }
  return out;
}
export function parseCron(expr) {
  const f = String(expr).trim().split(/\s+/);
  if (f.length !== 5) throw new Error('A schedule needs 5 parts: minute hour day month weekday');
  const [min, hour, dom, mon, dow] = f.map((x, i) => parseField(x, RANGES[i]));
  return { min, hour, dom, mon, dow, domAny: f[2] === '*', dowAny: f[4] === '*' };
}
// A schedule's cron may hold several 5-part lines separated by ";" (#1800), so one schedule can run at 8:00 and 16:30:
// it runs at every time any line gives. parseCron stays one line (a cloud routine takes only one).
export function parseSchedule(expr) {
  const lines = String(expr).split(';').map((x) => x.trim()).filter(Boolean);
  if (!lines.length) throw new Error('A schedule needs 5 parts: minute hour day month weekday');
  return lines.map(parseCron);
}
function matches(c, d) {
  if (!c.min.has(d.getMinutes()) || !c.hour.has(d.getHours()) || !c.mon.has(d.getMonth() + 1)) return false;
  const domOk = c.dom.has(d.getDate()), dowOk = c.dow.has(d.getDay());
  // Standard cron: when both day fields are limited, either one matching is enough.
  return c.domAny || c.dowAny ? domOk && dowOk : domOk || dowOk;
}
// When the clocks go back, the hour before the change happens twice. A time in the
// second copy of that hour is not a run time of its own, so it does not run twice.
function repeatedTime(d) {
  const back = d.getTimezoneOffset() - new Date(d.getTime() - 3 * 3600e3).getTimezoneOffset(); // minutes the clocks went back in the last 3 hours
  if (back <= 0) return false;
  const first = new Date(d.getTime() - back * 60e3);
  return first.getDate() === d.getDate() && first.getHours() === d.getHours() && first.getMinutes() === d.getMinutes();
}
const isRunTime = (cs, d) => cs.some((c) => matches(c, d)) && !repeatedTime(d);
// Steps a real minute at a time. (Stepping the local clock with setMinutes jumps an
// hour, or gets stuck, around a daylight saving change.)
const MINUTE = 60e3, LOOK = 400 * 1440;
// The most recent scheduled time at or before `from`, looking back up to 400 days.
export function previousRun(expr, from = new Date()) {
  const c = parseSchedule(expr);
  let t = Math.floor(new Date(from).getTime() / MINUTE) * MINUTE;
  for (let i = 0; i < LOOK; i++, t -= MINUTE) if (isRunTime(c, new Date(t))) return new Date(t);
  return null;
}
export function nextRun(expr, from = new Date()) {
  const c = parseSchedule(expr);
  let t = Math.floor(new Date(from).getTime() / MINUTE) * MINUTE + MINUTE;
  for (let i = 0; i < LOOK; i++, t += MINUTE) if (isRunTime(c, new Date(t))) return new Date(t);
  return null;
}

// ---------- the schedule list ----------
// isPaused: Docket is paused (Pause all); due runs wait and start after Resume all.
// logEvent: where a failed save of the list is recorded (portal-events.log). isHeld: a schedule whose runs wait for now
// (a job of an agent that is switched off, #1472); what it misses meanwhile is not caught up (see setEnabled).
// park: adds a parked session for a reminder's or script's run, and returns its id (#1721). runScript: runs a script's
// command, resolving to { code, output, timedOut, error }.
export function createScheduler({ file, clients, startRun, park, runScript, isRunning, onChange, isPaused = () => false, isHeld = () => false, log = console.log, logEvent = log }) {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(file, 'utf8')).map(withKind); } catch {} // a schedule from before kinds runs sessions, as it did
  const scripting = new Set(); // schedules whose command is running now
  // Written to a spare file and swapped in, so stopping mid-write cannot leave a half-written list. A file held for a
  // moment by another program is tried again shortly and never throws (#1279); while it is failing, the next try waits.
  const saver = createSaver({ file, text: () => JSON.stringify(list, null, 2), log: logEvent });
  const save = () => { if (saver.failing()) saver.save(); else saver.now(); onChange?.(); };
  const clientOf = (s) => clients.find((c) => c.id === s.client);
  const promptFile = (s) => path.join(clientOf(s).home, 'scheduled-tasks', s.id, 'SKILL.md');

  function readPrompt(s) {
    const text = fs.readFileSync(promptFile(s), 'utf8');
    return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim(); // drop the name/description header
  }

  function view(s) {
    let next = null, error = null;
    try {
      // Done for now (#1824): the next run is the first one at or after skipUntil.
      const from = skipping(s) ? new Date(new Date(s.skipUntil).getTime() - MINUTE) : new Date();
      if (s.enabled) next = s.fireAt ? (new Date(s.fireAt) > new Date(s.lastRunAt || 0) && new Date(s.fireAt) >= from ? s.fireAt : null) : nextRun(s.cron, from)?.toISOString();
    } catch (e) { error = e.message; }
    // lastRunAt is when not to catch up from (made, or turned back on): not a run. lastRanAt is its last real run, or null
    // for one that never ran (#1690); a schedule from before runs were kept counts lastRunAt once it started a session.
    const lastRanAt = s.runs?.[0]?.at || (s.lastSessionId ? s.lastRunAt : null);
    return { ...s, skipUntil: skipping(s) ? s.skipUntil : undefined, nextRunAt: next, error, running: !!(s.lastSessionId && isRunning(s.lastSessionId)) || scripting.has(s.id), lastRanAt, commandConfirmed: confirmed(s) };
  }
  // Done for now (#1824): a schedule whose runs are skipped until skipUntil. Once that passes the field is spent (tick drops it).
  const skipping = (s, now = new Date()) => !!s.skipUntil && new Date(s.skipUntil) > now;
  function setSkip(s, until) {
    if (until === null || until === undefined || String(until).trim() === '') { delete s.skipUntil; return; }
    const d = skipDate(until);
    if (!d) throw new Error(`Not a date: ${until}`);
    if (d <= new Date()) delete s.skipUntil; else s.skipUntil = d.toISOString();
  }
  // A script's command runs only as the user confirmed it in the Schedules editor; a session can never confirm one.
  const confirmed = (s) => s.kind !== 'script' || (!!s.command && s.confirmedCommand === s.command);
  // A script schedule's own settings, checked; null fields drop. Throws on a bad one.
  function scriptFields(kind, { command, timeoutSec, escalate, pattern, onNoEscalate }, was = {}) {
    if (kind !== 'script') return { command: null, timeoutSec: null, escalate: null, pattern: null, onNoEscalate: null };
    const f = { command: String(command ?? was.command ?? '').trim(), timeoutSec: scriptTimeout(timeoutSec ?? was.timeoutSec),
      escalate: escalate ?? was.escalate ?? 'never', pattern: String(pattern ?? was.pattern ?? '').trim(), onNoEscalate: onNoEscalate ?? was.onNoEscalate ?? 'park' };
    const why = kindRefusal({ kind, command: f.command, escalate: f.escalate, pattern: f.pattern, onNoEscalate: f.onNoEscalate, confirmSession: true });
    if (why) throw new Error(why);
    if (f.onNoEscalate === 'park') f.onNoEscalate = null; // the default, as before #1824: not kept
    return f;
  }
  const setFields = (s, f) => { for (const [k, v] of Object.entries(f)) if (v === null || v === '') delete s[k]; else s[k] = v; };

  // A session's id, or for a script a promise of one, once its command has run (null when nothing started).
  function run(s, { missed = null, manual = false } = {}) {
    if (s.lastSessionId && isRunning(s.lastSessionId)) { log(`[schedule] ${s.id}: last run still working, skipped`); return null; }
    if (scripting.has(s.id)) { log(`[schedule] ${s.id}: its command is still running, skipped`); return null; }
    if (!confirmed(s)) throw new Error('its command waits for the user to confirm it in the Schedules editor');
    const prompt = readPrompt(s);
    const note = missed ? `\n\n(The portal is running this now because the scheduled time, ${new Date(missed).toLocaleString()}, was missed while the portal was not running.)` : '';
    // The run is saved as done before its session starts: if Docket stops in between,
    // the run is lost rather than repeated after the restart.
    const entry = { at: new Date().toISOString(), sessionId: null, missed, manual };
    s.lastRunAt = entry.at;
    s.runs = [entry, ...(s.runs || [])].slice(0, 20);
    if (s.fireAt) s.enabled = false; // a one-time task is used up by any run, Run now included
    save();
    const cwd = s.folder || clientOf(s).folder;
    const at = { client: s.client, cwd, title: s.title, scheduleId: s.id, runAt: entry.at, groupId: s.groupId || null };
    // Starts the session, or parks one with the draft (a reminder's prompt as it is: the missed-run note is for an AI).
    const begin = (how, text) => {
      let sessionId;
      try { sessionId = how === 'park' ? park({ ...at, kind: s.kind, draft: text }) : startRun({ ...at, prompt: text }); }
      catch (e) {
        // Not tried again: the session may have started before the error.
        entry.error = e.message; save();
        log(`[schedule] ${s.id}: could not start the run: ${e.message}`);
        return null;
      }
      entry.sessionId = sessionId;
      if (how === 'park') entry.parked = true;
      s.lastSessionId = sessionId;
      save();
      log(`[schedule] ran ${s.id} (${s.kind}${how === 'park' ? ', parked' : ''})${missed ? ' (catching up a missed run)' : ''}${manual ? ' (run now)' : ''}`);
      return sessionId;
    };
    if (s.kind === 'reminder') return begin('park', prompt);
    if (s.kind !== 'script') return begin('start', prompt + note);
    scripting.add(s.id); onChange?.();
    const timeoutSec = scriptTimeout(s.timeoutSec);
    return Promise.resolve().then(() => runScript({ command: s.command, cwd, timeoutSec, client: s.client }))
      .catch((e) => ({ code: null, output: '', error: e.message }))
      .then((r) => {
        entry.exit = r.error ? 'error' : r.timedOut ? 'timeout' : r.code;
        const up = escalates(s, r); // the user's rule: start the AI session at once
        if (up) entry.escalated = true;
        // The script says its schedule is done for now (#1824): later runs are skipped until that date.
        const until = skipMarker(r.output);
        if (until && until > new Date()) { s.skipUntil = entry.skipUntil = until.toISOString(); log(`[schedule] ${s.id}: done for now, skipped until ${s.skipUntil}`); }
        if (!up && s.onNoEscalate === 'log') { // a quiet run (#1824): kept in the runs with the end of its output, no row parked
          entry.quiet = true;
          entry.output = String(r.error || r.output || '').replace(/\s+$/, '').slice(-500);
          save();
          log(`[schedule] ran ${s.id} (script, logged quietly)${missed ? ' (catching up a missed run)' : ''}${manual ? ' (run now)' : ''}`);
          return null;
        }
        return begin(up ? 'start' : 'park', scriptDraft(prompt, { ...r, timeoutSec }));
      })
      .finally(() => { scripting.delete(s.id); onChange?.(); });
  }

  // Every run-time that has passed since the last run means a run is due. Only
  // one run happens, however many were missed.
  function tick() {
    if (isPaused()) return;
    const now = new Date();
    for (const s of list) {
      if (!s.enabled || !clientOf(s) || isHeld(s)) continue;
      if (s.skipUntil) { // done for now (#1824): no runs until then, and none caught up from the time skipped
        if (skipping(s, now)) continue;
        if (!s.lastRunAt || new Date(s.lastRunAt) < new Date(s.skipUntil)) s.lastRunAt = s.skipUntil;
        delete s.skipUntil; save();
      }
      try {
        const due = s.fireAt ? new Date(s.fireAt) : previousRun(s.cron, now);
        if (!due || due > now) continue;
        if (s.lastRunAt && new Date(s.lastRunAt) >= due) continue;
        const late = now - due > 3 * 60 * 1000;
        run(s, { missed: late ? due.toISOString() : null });
      } catch (e) { log(`[schedule] ${s.id}: ${e.message}`); }
    }
  }
  const timer = setInterval(tick, 30 * 1000);
  setTimeout(tick, 5000); // on start-up: catch up anything missed while the portal was off

  return {
    list: (clientId) => list.filter((s) => !clientId || s.client === clientId).map(view),
    get: (id) => list.find((s) => s.id === id),
    runNow: (id) => { const s = list.find((x) => x.id === id); return s ? run(s, { manual: true }) : null; },
    // Done for now (#1824): skips the schedule's runs until that date (a bare date is its local start); empty clears it.
    skipUntil(id, until) {
      const s = list.find((x) => x.id === id); if (!s) throw new Error('Unknown schedule');
      setSkip(s, until); save(); return view(s);
    },
    setEnabled(id, enabled) {
      const s = list.find((x) => x.id === id); if (!s) return false;
      if (enabled && !confirmed(s)) throw new Error('A script schedule stays off until the user confirms its command in the Schedules editor');
      s.enabled = !!enabled;
      // Turning a schedule back on does not replay what was missed while it was off.
      if (enabled && s.cron) s.lastRunAt = new Date().toISOString();
      save(); return true;
    },
    // Adds a schedule. Its instructions live in <client home>\scheduled-tasks\<id>\SKILL.md,
    // the same place the Claude desktop app keeps them. agentId: the agent whose runs it starts (#1399), kept on it.
    // kind: reminder, script or session (#1721). A script's command, time limit and escalation rule; confirmed: the user
    // confirmed the command (the Schedules editor), else the schedule stays off until they do.
    add({ id, client, title, cron, fireAt, folder, prompt, lastRunAt, agentId, kind = 'session', command, timeoutSec, escalate, pattern, onNoEscalate, confirmed: ok = false }) {
      if (!['reminder', 'script', 'session'].includes(kind)) throw new Error('kind must be reminder, script or session');
      const fields = scriptFields(kind, { command, timeoutSec, escalate, pattern, onNoEscalate });
      if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(id)) throw new Error('id must be lower-case letters, numbers and dashes');
      if (list.some((x) => x.id === id)) throw new Error(`A schedule named ${id} already exists`);
      if (cron) parseSchedule(cron); else if (!fireAt || isNaN(Date.parse(fireAt))) throw new Error('Give a cron schedule or a one-time fireAt date');
      const s = { id, client, title: title || id, kind, cron: cron || null, fireAt: fireAt || null, folder: folder || null, enabled: true,
        lastRunAt: lastRunAt || new Date().toISOString(), lastSessionId: null, runs: [], ...(agentId ? { agentId } : {}) };
      setFields(s, fields);
      if (kind === 'script') { if (ok) s.confirmedCommand = s.command; else s.enabled = false; }
      if (prompt !== undefined) {
        fs.mkdirSync(path.dirname(promptFile(s)), { recursive: true });
        fs.writeFileSync(promptFile(s), `---\nname: ${id}\ndescription: ${String(title || id).replace(/\n/g, ' ')}\n---\n\n${prompt}\n`);
      }
      if (!fs.existsSync(promptFile(s))) throw new Error(`No instructions file at ${promptFile(s)}`);
      list.push(s); save(); return view(s);
    },
    // Full detail for the editor: the schedule plus its instructions.
    detail(id) {
      const s = list.find((x) => x.id === id); if (!s) return null;
      let prompt = ''; try { prompt = readPrompt(s); } catch {}
      return { ...view(s), prompt };
    },
    // Change any of title, schedule (cron or one-time fireAt), folder, instructions and the group its runs start in
    // (groupId: a session-list group id, or '' / null for No group). kind and a script's fields (#1721): a changed command
    // turns the schedule off until confirmCommand, the user's yes in the Schedules editor, names that exact command.
    // skipUntil (#1824): done for now until that date; '' or null clears it.
    update(id, { title, cron, fireAt, folder, prompt, groupId, kind, command, timeoutSec, escalate, pattern, onNoEscalate, confirmCommand, skipUntil }) {
      const s = list.find((x) => x.id === id); if (!s) throw new Error('Unknown schedule');
      if (cron !== undefined && cron) parseSchedule(cron);
      if (fireAt !== undefined && fireAt && isNaN(Date.parse(fireAt))) throw new Error('That one-time date is not valid');
      if (kind !== undefined && !['reminder', 'script', 'session'].includes(kind)) throw new Error('kind must be reminder, script or session');
      const k = kind || s.kind;
      if (skipUntil !== undefined && skipUntil !== null && String(skipUntil).trim() && !skipDate(skipUntil)) throw new Error(`Not a date: ${skipUntil}`);
      if (kind !== undefined || [command, timeoutSec, escalate, pattern, onNoEscalate].some((x) => x !== undefined)) {
        setFields(s, scriptFields(k, { command, timeoutSec, escalate, pattern, onNoEscalate }, s.kind === 'script' ? s : {}));
        s.kind = k;
        if (k !== 'script') delete s.confirmedCommand;
        else if (s.confirmedCommand !== s.command) { delete s.confirmedCommand; s.enabled = false; }
      }
      if (confirmCommand !== undefined) {
        if (s.kind !== 'script' || String(confirmCommand).trim() !== s.command) throw new Error('That is not this schedule\'s command: nothing confirmed');
        s.confirmedCommand = s.command; s.enabled = true;
        if (s.cron) s.lastRunAt = new Date().toISOString(); // turning on does not replay what was missed while it was off
      }
      if (title !== undefined) s.title = String(title).trim() || s.id;
      if (cron) { s.cron = cron; s.fireAt = null; }
      else if (fireAt) { s.fireAt = new Date(fireAt).toISOString(); s.cron = null; if (new Date(s.fireAt) > new Date() && confirmed(s)) s.enabled = true; }
      if (folder !== undefined) s.folder = String(folder).trim() || null;
      if (groupId !== undefined) { if (groupId) s.groupId = String(groupId); else delete s.groupId; }
      if (skipUntil !== undefined) setSkip(s, skipUntil);
      if (prompt !== undefined) {
        fs.mkdirSync(path.dirname(promptFile(s)), { recursive: true });
        fs.writeFileSync(promptFile(s), `---\nname: ${s.id}\ndescription: ${String(s.title).replace(/\n/g, ' ')}\n---\n\n${String(prompt).trim()}\n`);
      }
      save();
      return this.detail(id);
    },
    // Hands the schedule to an agent (#1472: a schedule made an agent becomes one of its jobs), or back (null). It runs as
    // before, now through the agent.
    setAgent(id, agentId) {
      const s = list.find((x) => x.id === id); if (!s) throw new Error('Unknown schedule');
      if (agentId) s.agentId = agentId; else delete s.agentId;
      save(); return view(s);
    },
    // Takes the schedule off the list. Its instructions file is left where it is.
    remove(id) { const n = list.length; list = list.filter((x) => x.id !== id); if (list.length !== n) save(); return list.length !== n; },
    // A saved copy of a schedule, as kept, and putting one back: the Undo of Delete (#1340).
    copy(id) { const s = list.find((x) => x.id === id); return s ? structuredClone(s) : null; },
    restore(s) { if (list.some((x) => x.id === s.id)) throw new Error(`A schedule named ${s.id} already exists`); list.push(structuredClone(s)); save(); return view(s); },
    // The chat session used to edit this schedule.
    setEditor(id, sessionId) { const s = list.find((x) => x.id === id); if (s) { s.editorSessionId = sessionId; save(); } },
    stop() { clearInterval(timer); },
  };
}
