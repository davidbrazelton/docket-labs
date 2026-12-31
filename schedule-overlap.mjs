// When a schedule's run starts while an earlier run is still open (#1844). A schedule skips a run only while its last
// run is working; one that stopped without being done, waits on the person or has a reply they have not read lets the
// next run start beside it. The new run is told about that one (openRunNote), and when a newer run's turn is done the
// older runs no one has worked in since it started are superseded by it (supersededRuns).
// Runs are { id, at (ms the run started), lastDone, doneAt, seenAt, archived, parked, lastUserAt (ms the person last wrote) }.

// The newest earlier run, when it is still open, with why: { id, at, why }; else null.
export function openRunOf(runs) {
  const r = runs.filter((x) => !x.archived && !x.parked).sort((a, b) => b.at - a.at)[0];
  if (!r) return null;
  if (!r.lastDone) return { id: r.id, at: r.at, why: 'not done' };
  if (!(r.seenAt >= r.doneAt)) return { id: r.id, at: r.at, why: 'unread' };
  return null;
}

const WHY = {
  'not done': 'its last turn did not end done, so it may have work left or be waiting on the user',
  unread: 'it finished, but the user has not opened it since',
};
// The context line for the new run: which run is open, why, and the start of its last reply.
export function openRunNote(open, { said = '', when = (ms) => new Date(ms).toLocaleString() } = {}) {
  if (!open) return '';
  return `(From Docket: the previous run of this schedule, started ${when(open.at)} (session ${open.id}), is still open: ${WHY[open.why]}.`
    + (said ? ` Its last reply began: "${said}"` : '')
    + ' Before starting, decide whether this run picks up what that one left or replaces it, and say which in your reply.'
    + ' If you need more of it, mcp__portal__get_session_report reads it.)';
}

// The older runs a newer run supersedes once its turn is done: not archived or parked, not working now, and not written
// in by the person since the newer run started. Returns their ids.
export function supersededRuns(runs, newer, { working = () => false } = {}) {
  return runs.filter((r) => r.id !== newer.id && r.at < newer.at && !r.archived && !r.parked && !working(r.id)
    && !((r.lastUserAt || 0) >= newer.at)).map((r) => r.id);
}

// Once, for runs that overlapped before superseding began (#1849): each schedule's newest run that is done supersedes
// the older runs supersededRuns allows, lastUserAt there being any activity in the run's log. Returns [{ id, by }].
export function supersedeBacklog(runs, { working = () => false } = {}) {
  const newer = runs.filter((r) => r.lastDone && !r.archived && !r.parked).sort((a, b) => b.at - a.at)[0];
  return newer ? supersededRuns(runs, newer, { working }).map((id) => ({ id, by: newer.id })) : [];
}
