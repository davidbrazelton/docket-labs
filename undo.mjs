// Undo for the actions that close or move things (#1340): archive, delete, group archive and delete, schedule delete,
// moves and End. Each desk keeps its last UNDO_KEEP actions in state.undo, newest first, so ☰ › Recently closed lists
// them after a reload. The page's undo toast and Ctrl+Z use the same list. What each entry holds is what it takes to
// put things back exactly: the session records' own fields as they were (a field that was not there stays not there).
export const UNDO_KEEP = 10;
export const MOVE_FIELDS = ['groupId', 'parentId', 'reportsTo'];

const VERBS = { archive: 'Archived', delete: 'Deleted', 'group-archive': 'Archived the group', 'group-delete': 'Deleted the group',
  'schedule-delete': 'Deleted the schedule', move: 'Moved', end: 'Ended' };

// Adds an entry at the top of a desk's list. Entries with the same batch (Delete N, Group N: one request per session)
// fold into one, so one toast and one row undo them all. Returns the entry as kept.
export function addUndo(list, entry) {
  const top = list[0];
  if (entry.batch && top?.batch === entry.batch && top.kind === entry.kind) {
    top.n = (top.n || 1) + (entry.n || 1);
    top.at = entry.at;
    if (entry.data?.items) top.data.items.push(...entry.data.items);
    if (entry.data?.recs) for (const [id, r] of Object.entries(entry.data.recs)) if (!(id in top.data.recs)) top.data.recs[id] = r;
    if (entry.data?.ids) top.data.ids.push(...entry.data.ids.filter((x) => !top.data.ids.includes(x)));
    if (entry.data?.was) Object.assign(top.data.was, entry.data.was);
    top.sessionId = null;
    return top;
  }
  list.unshift(entry);
  list.splice(UNDO_KEEP);
  return entry;
}
// What the toast and the ☰ row say: Archived "Title", Deleted "Title" and 2 more, Deleted the group "Work".
export function undoText(e) {
  const verb = VERBS[e.kind] || 'Changed', n = e.n || 1;
  return `${verb} "${e.title || 'Untitled'}"${n > 1 ? ` and ${n - 1} more` : ''}`;
}
// The entry as the page sees it: never the saved copies themselves.
export const undoView = (e) => ({ id: e.id, kind: e.kind, at: e.at, text: undoText(e), sessionId: e.sessionId || null, n: e.n || 1 });

// The move fields of these session records as they are now: { id: { groupId: 'g1' } }, or null for no record at all.
export function snapFields(sessions, ids, keys = MOVE_FIELDS) {
  const out = {};
  for (const id of ids) {
    const rec = sessions[id];
    out[id] = rec ? Object.fromEntries(keys.filter((k) => k in rec).map((k) => [k, rec[k]])) : null;
  }
  return out;
}
// Puts snapFields' copy back: a field that was there gets its old value, one that was not is removed again.
export function putFields(sessions, snap, clientId, keys = MOVE_FIELDS) {
  for (const [id, was] of Object.entries(snap)) {
    if (!was && !sessions[id]) continue;
    const rec = (sessions[id] ||= { client: clientId });
    for (const k of keys) { if (was && k in was) rec[k] = was[k]; else delete rec[k]; }
  }
}

// A group about to be deleted: the group itself, where it was in the list, and which sessions and schedules were in it.
export function groupDeleteSnap(groups, g, sessions, schedules = []) {
  return { group: { ...g }, index: groups.indexOf(g),
    sessions: Object.entries(sessions).filter(([, r]) => r.groupId === g.id).map(([id]) => id),
    schedules: schedules.filter((s) => s.groupId === g.id).map((s) => s.id) };
}
// Puts a deleted group back where it was, with its sessions in it again. Returns the schedules to move back into it.
export function groupBack(groups, snap, sessions) {
  if (groups.some((x) => x.id === snap.group.id)) throw new Error('That group is back already');
  groups.splice(Math.max(0, Math.min(snap.index, groups.length)), 0, { ...snap.group });
  for (const id of snap.sessions) if (sessions[id] && sessions[id].groupId === undefined) sessions[id].groupId = snap.group.id;
  return snap.schedules;
}

// A session about to be deleted: its record, and the move fields of the sessions it started (they go to the top level).
export function deleteSnap(sessions, id, kidIds) {
  return { rec: sessions[id] ? structuredClone(sessions[id]) : null, kids: snapFields(sessions, kidIds) };
}
// Brings a deleted session's record back, and the sessions it started back under it. Returns the new deleted list.
export function deleteBack(sessions, deleted, id, snap, clientId) {
  if (snap.rec) sessions[id] = structuredClone(snap.rec);
  putFields(sessions, snap.kids, clientId);
  return (deleted || []).filter((x) => x !== id);
}
