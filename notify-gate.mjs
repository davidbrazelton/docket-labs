// Hidden desks never reach the person (#1367). A hidden desk (☰ > Desks > Manage > Hide) and every session in its
// family (its own sessions, its schedules' runs and watches, and the sessions they started, on any desk) make no
// desktop alert, chime, cache tone, Read aloud line, count in a tab or the title, or notice on another computer.
// This is the one check: the app marks each such session quiet in what it sends its pages and other computers
// (server.mjs summary), and the page asks mayNotify, which also honours quiet, before every alert it makes.
// test/notify-gate.test.mjs fails when an alert in the page skips it.

// id: a session; deskOf(id): its desk id; parentOf(id): the session that started it, if any; hidden(deskId): true
// for a hidden desk. True when nothing in the session's line up to the top is on a hidden desk.
export function mayNotify(id, { deskOf, parentOf, hidden }) {
  const seen = new Set();
  for (let x = id; x && !seen.has(x); x = parentOf(x)) {
    seen.add(x);
    if (hidden(deskOf(x))) return false;
  }
  return true;
}
