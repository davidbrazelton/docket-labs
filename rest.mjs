// Resting an idle session: the rules, kept apart from the server so they can be tested.
// A Claude session left idle keeps its whole process tree (claude, its MCP servers, a browser) in memory for as long as
// it is open. Past the set time Docket lets that go (restSession in server.mjs): the session stays in the list with its
// chat, marked resting, and its next message starts it again with resume. The default, 60 minutes, matches the 1-hour
// prompt cache, so a resume after that costs no more than carrying on would have.

export const REST_DEFAULT = 60;

// The minutes setting: a whole number from 0 (never) up to a week; anything else is the default.
export function restMinutes(v) {
  const n = Number(v);
  return v === undefined || v === null || v === '' || !Number.isFinite(n) || n < 0 ? REST_DEFAULT : Math.min(Math.round(n), 7 * 24 * 60);
}

// Whether a live session may rest now. Only a Claude session (its own transcript resumes it; Grok and Codex keep their
// chat in Docket's copy, see keepsChat) that is idle with nothing under way or waiting on the person, and has been
// quiet for the set time. now and lastActivity in ms. One with child sessions still working (kidsWorking) waits for them:
// their reports wake it, and keep-warm keeps its cache meanwhile.
export function restDue(s, { minutes = REST_DEFAULT, now = Date.now(), runningJobs = 0, kidsWorking = 0, signInOpen = false, paused = false } = {}) {
  if (!minutes || paused) return false;
  if ((s.engine || 'claude') !== 'claude') return false;
  if (s.status !== 'idle' || s.resting || s.waking || s.reloading || s.compacting) return false;
  if (runningJobs > 0 || kidsWorking > 0 || s.heldTurn || s.asks > 0 || signInOpen) return false;
  return now - (s.lastActivity || now) >= minutes * 60000;
}

// On battery, a shorter time (state.restBatteryMinutes, default 10): each idle session holds about 700 MB with its browser,
// which a laptop pays for in charge. 0 is off: the normal setting applies on battery too.
export const REST_BATTERY_DEFAULT = 10;

export function restBatteryMinutes(v) {
  const n = Number(v);
  return v === undefined || v === null || v === '' || !Number.isFinite(n) || n < 0 ? REST_BATTERY_DEFAULT : Math.min(Math.round(n), 7 * 24 * 60);
}

// The minutes that apply now. onBattery is the perf sampler's power state: true on battery, false plugged in, null when
// unknown or a desktop with no battery, which keep the normal setting. On battery the shorter of the two wins, and the
// battery time also applies when the normal setting is never.
export function restMinutesFor({ minutes, batteryMinutes, onBattery }) {
  if (onBattery !== true || !batteryMinutes) return minutes;
  return minutes ? Math.min(minutes, batteryMinutes) : batteryMinutes;
}

// A session whose last turn was marked done (#1623) rests sooner: state.restDoneMinutes, default 15. Over 37 days 79% of
// done turns never got another message, and of those reopened only 16 came back between 15 and 60 minutes (9 between
// 10 and 15, so 10 would be too soon). Waking within the hour costs about 3 s and no cache rewrite. 0 is off: the
// normal setting applies to done sessions too.
export const REST_DONE_DEFAULT = 15;

export function restDoneMinutes(v) {
  const n = Number(v);
  return v === undefined || v === null || v === '' || !Number.isFinite(n) || n < 0 ? REST_DONE_DEFAULT : Math.min(Math.round(n), 7 * 24 * 60);
}

// The minutes for one session: a done one takes the shorter of the two. Never (minutes 0) stays never.
export const restMinutesOf = ({ minutes, doneMinutes, done }) => (minutes && done && doneMinutes ? Math.min(minutes, doneMinutes) : minutes);

// Short on memory: free under 15% of installed or under 3 GB. Then idle sessions rest early (earlyRests).
export const LOW_MEMORY = { share: 0.15, bytes: 3 * 2 ** 30, floorDoneMin: 5, floorMin: 15, perSession: 400 * 2 ** 20 };
export const memoryShort = ({ free, total, cfg = LOW_MEMORY }) => Number.isFinite(free) && free >= 0 && total > 0 && free < Math.max(total * cfg.share, cfg.bytes);

// Which sessions to rest now because memory is short, most worth it first: done ones before others, then the longest
// idle. list: [{ s, done, asked, kidsWorking, runningJobs, signInOpen }]. Each must be free to rest (restDue at its floor:
// 5 min for done, 15 for others) and not waiting on the person (asked: its turn ended on a question or a merge ask). Only as many as would bring free memory back over the
// threshold, at cfg.perSession each (a session's tree measured 170-494 MB), and at least one while it is short.
// Returns [{ s, why }].
export function earlyRests(list, { free, total, now = Date.now(), paused = false, cfg = LOW_MEMORY } = {}) {
  if (!memoryShort({ free, total, cfg })) return [];
  const gb = (b) => (b / 2 ** 30).toFixed(1);
  const fit = list.filter((x) => !x.asked && restDue(x.s, { minutes: x.done ? cfg.floorDoneMin : cfg.floorMin, now, runningJobs: x.runningJobs, kidsWorking: x.kidsWorking, signInOpen: x.signInOpen, paused }))
    .sort((a, b) => (b.done - a.done) || ((a.s.lastActivity || now) - (b.s.lastActivity || now)));
  const need = Math.max(1, Math.ceil((Math.max(total * cfg.share, cfg.bytes) - free) / cfg.perSession));
  return fit.slice(0, need).map((x) => ({ s: x.s, why: `memory short (${gb(free)} GB free of ${gb(total)} GB); ${x.done ? 'done' : 'idle'} ${Math.round((now - (x.s.lastActivity || now)) / 60000)} min` }));
}
