// The Tips deck (#1429, #1564): one tip per area a user would brag about, browsed from ☰ > Help > Tips, newest unseen first.
// Each tip has the version it last changed in (none for the core features that came before tips), a category, a
// sentence or two, and optionally: where (the real control Show me rings: a CSS selector, or menu:<item> for an
// item of ☰), shot (the screenshot scripts/tip-shots.mjs takes for it, kept as
// tips/<id>.webp: see there), icon (shown when there is no screenshot) and os ('win' or 'mac': only there). A tip's id,
// version and title stay on its first line (tipsNews reads them from the text).
// A release that bumps the middle version number rewrites the tip for its area with that version, adds one only when
// none covers it, or gives a line in NO_TIP saying why it has none (test/tip-deck.test.mjs checks it). The deck stays
// small and plain (#1529), and the test checks that too: at most 40 tips and 12 per category; a title of at most 40
// characters naming the feature; one or two sentences of at most 200 characters saying what to do and where, without
// filler (seamlessly, simply, just, easily, you can…) and without repeating the title. The page's rules for order,
// filters and when the deck shows by itself are here, apart from the page, so they can be tested.
export const CATS = ['Sessions', 'Desks', 'Agents', 'Plans', 'Voice', 'Costs', 'Safety', 'Setup'];

export const TIPS = [
  // ---------- From updates, newest first. A tip that took others in has the newest version among them.
  { id: 'dots', version: '1.374.0', cat: 'Sessions', icon: '●', title: 'Read a row at a glance',
    text: 'The dot is blue while working, orange when it waits on you, green when done. A shaded ↳ count shows work in sessions under it; Details > Under it lists their pull requests.',
    where: '#list', shot: { at: '#tasksBody .dsec[data-fold="kids"], #tasksBody .kid-w', ring: '', open: 'underIt' } },
  { id: 'talk-and-read-aloud', version: '1.363.0', cat: 'Voice', icon: '🎙', title: 'Talk to Docket',
    text: 'Hold the talk key and say what you want, or ask about any session ("what did the T3 one find?") for a short spoken answer. Docket reads actions back and acts on your yes.',
    where: '#talkBtn', shot: { at: '#talkMenu, #talkMenu .tp-sub-menu:not([hidden])', open: 'listen', ring: '#talkMenu [data-talk-sub="listen"]' } },
  { id: 'agent-stops', version: '1.398.0', cat: 'Agents', icon: '🚦', title: 'Agent hard stops and permission mode',
    text: 'In an agent\'s Edit setup, pick Ask, Auto or Bypass for its runs and the sessions they start. At Decides, except the hard stops, tick what its runs may do without you.',
    where: '#tabAgents', shot: { at: '#list .ag-form', open: 'agentStops', ring: '#list .ag-mode' } },
  { id: 'read-any', version: '1.358.0', cat: 'Voice', icon: '🔊', title: 'Read aloud, answer out loud',
    text: 'Hear questions word for word, outcomes or replies (🎙▾ > Read aloud > Detail). Answer without naming a session: it goes to the one read last, shown in the talk band as Talking about.',
    where: '#talkBtn', shot: { at: '#talkMenu, #talkMenu .tp-sub-menu:not([hidden])', open: 'level', ring: '#talkMenu [data-talk="detail-question"]' } },
  { id: 'agent-runs', version: '1.348.0', cat: 'Agents', icon: '🧑‍💼', title: 'Agent runs in the list',
    text: 'Each agent run carries its agent\'s icon (set in its Setup > Edit setup) and waits in ⏰ Scheduled runs. Drag one into a group and that agent\'s later runs go there too.',
    where: '#list', shot: { at: '#list', open: 'agentRuns', ring: '#list .gsec[data-gid="__sched"]' } },
  { id: 'schedules', version: '1.394.0', cat: 'Agents', icon: '📅', title: 'Reminders, scripts, done for now',
    text: '🔔 Reminder leaves a draft to Start; ▶ Script runs a command you confirmed, and Otherwise: only log the run keeps empty checks off your list. A run can mark its schedule done until a date.',
    where: '#tabAgents', shot: { at: '#composer', open: 'reminder', ring: '#qTray [data-bar-act="park-start"]' } },
  { id: 'numbered-questions', version: '1.344.0', cat: 'Sessions', icon: 'Q', title: 'Answer questions your way',
    text: 'Type in a question\'s own box and press Enter, or press Q5 ↓ to start its line in the typing box. Or answer by number (Q5) in any order, or with ✓ Take recommended.',
    shot: { at: '.qhl[data-q="3"]', open: 'quickAnswer', ring: '' } },
  // labs:start
  { id: 'agents-tab', version: '1.339.0', cat: 'Agents', icon: '🤖', title: 'Agents',
    text: 'An agent is a schedule with a role, notes it keeps between runs, and several jobs. Ask any session to hand it a task, or to add or change one once you press Allow on its card.',
    where: '#tabAgents', shot: { at: '#list', open: 'agents', ring: '' } },
  { id: 'terminal', version: '1.338.0', cat: 'Sessions', icon: '🖥', title: 'Terminal',
    text: 'Opens a terminal signed in as the desk; ▾ picks the folder, shell, a program and Administrator, and the button repeats it. Run in Terminal on a command in a reply puts it in that terminal.',
    where: '#termSplit', shot: { at: '#ctx', open: 'terminal' } },
  { id: 'pause-all', version: '1.351.0', cat: 'Sessions', icon: '⏸', title: 'Pause a family, or everything',
    text: '⋯ > Pause stops a session and every session under it in one click, and Resume brings them back; ⏸ stops every desk. ☕ beside 🎙 keeps the computer awake while sessions work.',
    where: '#pauseBtn', shot: { at: '#toasts', open: 'pauseNote', ring: '' } },
  { id: 'fixed-start', version: '1.368.0', cat: 'Costs', icon: '🧱', title: 'The fixed cost of every message',
    text: 'Each message also sends Claude its instructions and tools. ☰ > Gauges > AI Usage > Fixed start shows what they are; right-click a group > Without claude.ai connectors to send less.',
    shot: { at: '#fixed', open: 'fixedStart', ring: '' } },
  { id: 'cold-wake', version: '1.364.0', cat: 'Costs', icon: '🧊', title: 'Fresh start before a costly reload',
    text: 'Send to a big session whose cache ran out and Docket shows what reloading it costs first. Start fresh with a handoff takes your message to a new session in its place.',
    shot: { at: '#dlg .dlg', open: 'coldWake', ring: '' } },
  { id: 'usage', version: '1.388.0', cat: 'Costs', icon: '📈', title: 'AI Usage and budgets',
    text: '☰ > Gauges > AI Usage adds up the AI cost; its Explain my spend starts a cheap session that says why it was high and what to change. A desk\'s daily budget stops sessions.',
    where: 'menu:gauges', shot: { at: '#explain', open: 'explain', ring: '' } },
  { id: 'restarts', version: '1.332.0', cat: 'Setup', icon: '♻', title: 'Keeps itself running',
    text: 'Docket restarts if it stops or freezes, and rolls back an update that won\'t start. Where GitHub or Git is blocked, it updates from a signed archive.',
    where: 'menu:about', shot: { at: 'menu:about' } },
  { id: 'github-per-repo', version: '1.330.0', cat: 'Desks', icon: '🔑', title: 'GitHub and Azure DevOps',
    text: 'Docket offers to connect the code host a desk\'s folders use. With several GitHub accounts, each repo uses the one named like its owner.' },
  { id: 'autopilot-rules', version: '1.383.0', cat: 'Agents', icon: '✈', title: 'Autopilot',
    text: '✈ can start suggested sessions, archive finished ones and nudge stalled plan tasks, each off until turned on. Once many sessions are done, a line over the list offers to archive them.',
    where: '#apBtn', shot: { at: '#apMenu', open: 'autopilot' } },
  { id: 'cloud-check', version: '1.325.0', cat: 'Agents', icon: '☁', title: 'Agents in the cloud',
    text: 'An agent can run on Anthropic\'s cloud with this computer off. Docket warns what won\'t work there, and a risky step waits for you.',
    where: '#tabAgents' },
  // labs:end
  { id: 'agent-triggers', version: '1.352.0', cat: 'Agents', icon: '⚡', title: 'Agents that react, and a copilot',
    text: 'A ⚡ job runs an agent when checks finish, a file changes, or something waits on you. Then it answers for you; Stop on the card keeps it yours.',
    where: '#tabAgents', shot: { at: '#events .cop-strip > :not(.cop-why)', open: 'copilot', ring: '' } },
  { id: 'clean-view', version: '1.376.0', cat: 'Sessions', icon: '🧹', title: 'Clean view',
    text: 'The details panel folds to a strip of icons with their values, and the top bar\'s icons wait behind ‹. › and ‹ fold or open each; right-click an icon to keep it out.',
    where: '#topMore, #trayFold, #dtray [data-tray-full]', shot: { at: '#topMore, #dtray', open: 'clean', ring: '#topMore, #dtray [data-tray-full]', zoom: 2 } },
  { id: 'zoom', version: '1.312.0', cat: 'Setup', icon: '🔍', title: 'Zoom',
    text: '− and + beside the gauges, or Ctrl with + − 0, size Docket from 50% to 200%.',
    where: '#zoomCtl', shot: { at: '#zoomCtl' } },
  { id: 'plans', version: '1.311.0', cat: 'Plans', icon: '📋', title: 'Plans for bigger work',
    text: '⋯ > Use a plan for this work splits the job into tasks, each run by its own session. Its badge shows when the plan stalls or needs you, and Docket keeps a quiet plan moving.',
    where: '#secToggles [data-sec="plan"]', shot: { at: '#tasksBody .plan', open: 'plan', ring: '' } },
  { id: 'summary-view', version: '1.350.0', cat: 'Sessions', icon: '🗂', title: 'Summary of every desk',
    text: '✉ Summary at the top shows cards from every desk in the list\'s place: what each session did and needs, to answer, merge or ✓ there. A desk tab brings the list back.',
    where: '#sumTop', shot: { at: '#sumView', open: 'summary', ring: '' } },
  { id: 'gauges', version: '1.300.0', cat: 'Costs', icon: '📊', title: 'Gauges',
    text: 'The top-bar gauges show Docket\'s memory and disk use over the computer\'s, amber when high. When turns run slow, a band says whose time it was.',
    where: '#gMem', shot: { at: '.gauges', ring: '' } },
  { id: 'undo', version: '1.292.0', cat: 'Sessions', icon: '↩', title: 'Undo',
    text: 'Archiving, deleting, moving or ending a session shows Undo. ☰ > Recently closed keeps the last few.',
    where: 'menu:recent', shot: { at: 'menu:recent', open: 'undo' } },
  { id: 'watches', version: '1.292.0', cat: 'Safety', icon: '👀', title: 'Protect live things',
    text: 'Watch a live site, file or ID: every session is told, and a change to it waits for your Continue. A desk can also ask before writes to test and block writes to production.',
    where: '#tabAgents', shot: { at: '#list', open: 'agents', ring: '#list .row:last-child' } },
  { id: 'refusals', version: '1.349.0', cat: 'Safety', icon: '⛔', title: 'When a step is stopped',
    text: 'When Auto mode stops a step, its card says why. Allow once lets it through; in an agent\'s run, Always for this agent lets its runs repeat that exact step, listed on the agent\'s page.',
    shot: { at: '#events .rcard', open: 'standing', ring: '#events [data-rcard-act="always"]' } },
  // labs:start
  { id: 'remote-desks', version: '1.380.0', cat: 'Desks', icon: '📡', title: 'Remote desks and your phone',
    text: 'Use a desk on another computer, or share one from here with a code. Remote Desks > Phones > Add a phone shows a code to scan: Docket on your phone answers and starts sessions.',
    where: 'menu:desks' },
  // labs:end
  { id: 'copy-desk', version: '1.286.0', cat: 'Desks', icon: '⧉', title: 'New desks',
    text: '☰ > Desks > Manage can copy a desk\'s setup, set one up from your company\'s page, or make a bare Vanilla desk for clean tests. Older Claude Code sessions can be brought in too.',
    where: 'menu:desks', shot: { at: '#dlg .dlg', open: 'manage', ring: '[data-shot-ring]' } },
  { id: 'inspector', version: '1.281.0', cat: 'Desks', icon: '🔍', title: 'The desk Inspector',
    text: 'What every session on a desk starts with: instructions, hooks, skills, connectors and allow rules in plain words. Turn off connectors a desk doesn\'t use.',
    where: 'menu:desks', shot: { at: '#profilePage', open: 'inspector', ring: '' } },
  { id: 'sites', version: '1.397.0', cat: 'Desks', icon: '🌐', title: 'A browser per desk',
    text: 'Links clicked on a desk open in its own browser profile: ☰ > Desks > Opens links in. Sessions browse with the desk\'s saved sign-ins, which 🌐 lists.',
    where: '#sitesBtn', shot: { at: '#dlg .co-dlb', open: 'deskBrowser', ring: '' } },
  { id: 'terminal-menus', version: '1.396.0', cat: 'Sessions', icon: '⌨', title: 'Slash commands and the + menu',
    text: 'Type /model, /mcp and the other Claude Code commands in the box for Docket\'s own view. + adds files from this computer, Google Drive or Google Photos.',
    where: '#attachBtn', shot: { at: '#addMenu, #attachBtn', open: 'addMenu', ring: '#attachBtn', zoom: 2 } },

  // ---------- Core features, from before tips
  { id: 'view-menu', cat: 'Sessions', icon: '👁', title: 'Choose what the list shows',
    text: '👁 sets the list for this desk: grouped or flat, which columns, cost for today or all time, and which link leads.',
    where: '#viewBtn', shot: { at: '#viewMenu', open: 'view' } },
  { id: 'needs-attention', cat: 'Sessions', icon: '✦', title: '✦ Only what needs you',
    text: '✦ hides every session that isn\'t working or waiting on you. Its number counts what\'s left.',
    where: '#attnCtl', shot: { at: '#list', open: 'attention', ring: '#attnCtl' } },
  { id: 'search-chats', cat: 'Sessions', icon: '❝', title: 'Search what was said',
    text: 'Search matches titles and folders. Turn on ❝ to search inside the conversations too.',
    where: '#textSearchBtn', shot: { at: '.search-row, #list', open: 'search', ring: '' } },
  { id: 'queue', version: '1.360.0', cat: 'Sessions', icon: '🚦', title: 'Queue mode and Top priority',
    text: 'Queue at the top caps how many sessions work at once. ⋯ > Top priority starts one now, pausing the last in line; right-click a group > High priority does it for every session in it.',
    where: '#queueInd', shot: { at: '#list .gsec:has(.gprio), #ctx', open: 'priorityGroup', ring: '' } },
  { id: 'help-key', cat: 'Setup', icon: '?', title: 'Hover anything, or press ?',
    text: 'Rest the pointer on any button to see what it does. ? lists every control and shortcut.',
    where: 'menu:helps', shot: { at: '#dlg .dlg', open: 'help', ring: '' } },
  { id: 'desks', cat: 'Desks', icon: '🗄', title: 'Desks keep work apart',
    text: 'Each desk has its own sign-in, settings, folders and sessions: one per company, client or project. Switch with the tabs or Alt+1 to 9.',
    where: '#clients', shot: { at: '#clients', ring: '' } },
  { id: 'permissions', cat: 'Safety', icon: '🔒', title: 'How much may it do?',
    text: 'The choice under the box sets what a session does without asking: Ask before acting, Accept edits, Auto or Bypass.',
    where: '#cPerm', shot: { at: '#cPerm' } },
  { id: 'setup-sync', version: '1.384.0', cat: 'Setup', icon: '💼', title: 'Nightly backups to your drive',
    text: 'Sessions, memory, plans and settings go to Google Drive, OneDrive, Dropbox or Box every night, and come back on a new computer. ☰ > Docket settings > Backup & restore.',
    where: 'menu:settings', shot: { at: '#dlg .dlg', open: 'backupPage', ring: '', zoom: 2 } },
  { id: 'shift', version: '1.366.0', cat: 'Costs', icon: '⚙', title: 'Shift, switch brand, new models',
    text: 'Shift in the model menu changes models as work needs; new ones get a card. Pick another brand beside it, or type /brand codex, and the same session carries on there.',
    where: '#cBrand', shot: { at: '#cBrand, #cModel', open: 'brandSwitch', ring: '#cBrand' } },
];

// Versions with no tip of their own, each with why. The key is the middle number's release, as '1.299'.
export const NO_TIP = {
  '1.395': "a card that explains itself when it shows (#1854): a send an agent's rules hold for you, with its exact text and Send it / Edit / Not now; nothing to find or set",
  '1.393': 'a band that explains itself when it shows (#1844): on an older run of a schedule that has a newer one, which run it is, with Open newest; nothing to find or set',
  '1.392': 'a statement on AI Usage that explains itself (#1836): Start fresh offers, taken and turned down, with what each saved or cost; nothing to do or set',
  '1.391': 'a Suggestions card that explains itself when it shows (#1835): a desk whose spend today is well past a usual day, with the session that cost most and why; nothing to find or set',
  '1.390': 'offered where it pays (#1834): Ways to save lists helper agents on the top gear with a Run helper agents on <gear> button, and the Desks screen\'s Helper agents setting has its own tooltip',
  '1.389': 'a band that explains itself when it shows (#1832): over a chat past 150K tokens, what each step costs, with Start fresh, Compact and Not now; nothing to find or set',
  '1.388': 'a card that explains itself (#1840): when a reply says something happens later, a Check-in? card offers a one-time reminder; nothing to find or set',
  '1.387': 'layout (#1829): the Usage page\'s cards become statements that add up to the total, with the same figures; the page explains itself',
  '1.386': 'setup wizard only (#1815, #1816, #1817, #1818): Install for me, online voices and a microphone test explain themselves on the first-run steps, and Auto as the start mode is a default; nothing to find later',
  '1.385': 'small (#1819): Schedule runs gets a clock button in the details panel\'s filter row and on the tray, like the other sections; their tooltips say what it is',
  '1.381': 'automatic safety (#1798): an agent at its daily limit has its running runs paused, and Docket stops sending a session the same automatic message over and over; nothing to do or set',
  '1.380': 'Docket Labs only (#1794): the phone app; its tip (remote-desks) is in a labs block, so the local-first copy has none',
  '1.379': 'not usable yet (#1793): the computer\'s side of Docket on a phone (Remote Desks > Phones), Docket Labs only; the tip comes with the phone app (#1794)',
  '1.378': 'internal (#1785): brand homes as data and a per-desk root; a new desk keeps its homes in <user>/Docket desks/<desk id>, existing desks unchanged; nothing to click',
  '1.376': 'automatic (#1753): the session list holds still while the pointer is over it and settles when it leaves; nothing to do or set',
  '1.375': 'a status tag that explains itself when it shows (#1745): No internet, or a service not answering, beside Reconnecting… on the top bar; nothing to click',
  '1.370': 'internal (#1714): perf samples kept 45 days in data/perf-archive, every strain start and queue release logged with its detail, for judging queue mode; nothing to click',
  '1.369': 'command line (#1707): stop-docket.cmd / stop-docket.sh quit Docket whatever state it is in; a troubleshooting step with no control in the page, in README.md and the install README',
  '1.365': 'automatic (#1681): Read aloud on computers connected to each other takes turns, one voice at a time; nothing to click',
  '1.361': 'indicator (#1647): a Top priority session\'s row shows ⚑ before its status while queue mode is on, fainter when it comes from its parent or group; its tooltip says which',
  '1.359': 'indicator (#1646): a paused session\'s dot is a pause mark, red when you paused it and yellow when it resumes by itself; its tooltip says how it ends',
  '1.357': 'automatic: done sessions rest after 15 minutes and idle ones sooner when memory runs short (#1623); no tip covers resting',
  '1.356': 'look (#1640): Summary and Queue in the top bar are icons with count pills; the Queue tray fills as slots fill, the numbers are in the tooltip',
  '1.354': 'indicator (#1626): a session waiting in queue mode shows a yellow pause mark and says its place in line over its chat, with Start now; it explains itself',
  '1.347': 'small (#1590): an image waiting in the box opens in the larger view chat images already had; the zoom-in cursor says so, no tip needed',
  '1.346': 'indicators (#1588): an agent\'s runs show the session list\'s state chip and open in the session view on a click, and its row says needs you; nothing new to learn',
  '1.345': 'layout (#1580): cut off, an error stop, a budget hold and a Reload to press moved from banners into Waiting on you',
  '1.344': 'small: the No group header gets the right-click menu of a group header (New session, New group…); no tip covers that menu',
  '1.342': 'the Tips deck itself (#1564): it needs no tip about itself',
  '1.319': 'internal: sessions\' long or backslash Bash commands on Windows run from a file instead of being refused; nothing to click',
  '1.310': 'cloud agents\' webhooks through the relay (#1445) were taken out again (#1450): they needed setup from each user',
  '1.313': 'cloud agents (Docket Labs only): the local-first copy has no cloud agents, so no tip there',
  '1.309': 'the Dispatcher it brought (#1423) retired into talk mode (#1470): the Talk to Docket tip covers it',
  '1.308': 'the Tips deck itself: it needs no tip about itself',
  '1.299': 'internal: both public copies are checked before they ship',
};

// -1, 0 or 1, by the numbers of x.y.z; a missing or odd part counts as 0.
export function cmpVersion(a, b) {
  const pa = String(a || '').split('.').map((n) => parseInt(n, 10) || 0), pb = String(b || '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}
const minor = (v) => String(v || '').split('.').slice(0, 2).join('.');

// The tips for this computer: those for its kind (os 'win' or 'mac') and none from a version newer than it runs.
export function tipsFor(tips = TIPS, { os = '', running = '' } = {}) {
  return tips.filter((t) => (!t.os || t.os === os) && (!running || !t.version || cmpVersion(t.version, running) <= 0));
}

// How new a tip is (#1564), for its pill and its dot: 'update' (from the middle version running now: New in 1.341),
// 'recent' (from the RECENT middle versions before it: New) or 'older' (older, or a core tip with no version: no pill).
// Newest first puts the unseen ones in that order, so after an update its own tips come first, and the daily tip draws
// from the older ones only once nothing newer is unseen.
export const RECENT = 15;
export function tipTier(t, running = '') {
  if (!t.version) return 'older';
  const mid = (v) => parseInt(String(v).split('.')[1], 10) || 0, now = running ? mid(running) : mid(t.version);
  const d = now - mid(t.version);
  return d <= 0 ? 'update' : d <= RECENT ? 'recent' : 'older';
}

// The deck's order: unseen first, then seen; within each, newest version first, then as listed.
export function tipOrder(tips, seen = []) {
  const have = new Set(seen);
  return tips.map((t, i) => ({ t, i })).sort((a, b) => (have.has(a.t.id) - have.has(b.t.id)) || cmpVersion(b.t.version, a.t.version) || a.i - b.i).map((x) => x.t);
}

// The chips: New (unseen), All, then each category that has a tip, in CATS order; n is how many each holds.
export function tipChips(tips, seen = []) {
  const have = new Set(seen);
  return [{ key: 'new', label: 'New', n: tips.filter((t) => !have.has(t.id)).length }, { key: 'all', label: 'All', n: tips.length },
    ...CATS.map((c) => ({ key: c, label: c, n: tips.filter((t) => t.cat === c).length })).filter((c) => c.n)];
}

// The tips under one chip, in the deck's order.
export function tipFilter(tips, seen = [], chip = 'new') {
  const have = new Set(seen), list = tipOrder(tips, seen);
  return chip === 'new' ? list.filter((t) => !have.has(t.id)) : chip === 'all' ? list : list.filter((t) => t.cat === chip);
}

// The deck that comes up by itself after an update (#1460): only the tips that update brought (fresh, from tipsStart)
// that are still unseen, in the deck's order. None: no deck for the update.
export function tipFresh(tips, seen = [], fresh = []) {
  const have = new Set(seen), want = new Set(fresh);
  return tipOrder(tips, seen).filter((t) => want.has(t.id) && !have.has(t.id));
}

// What a waiting update brings (#1518), for the update arrow's popover: from the incoming version's tips.mjs as text
// (read, never run), the tips newer than from, newest first, as { id, version, title }. A tip's id, version and title
// sit on its first line.
export function tipsNews(text, from) {
  const out = [];
  for (const m of String(text || '').matchAll(/\{\s*id:\s*'([^']+)',\s*version:\s*'([^']+)'.*?\btitle:\s*(['"])((?:\\.|(?!\3).)*)\3/g)) {
    if (from && cmpVersion(m[2], from) > 0) out.push({ id: m[1], version: m[2], title: m[4].replace(/\\(.)/g, '$1') });
  }
  return out.sort((a, b) => cmpVersion(b.version, a.version));
}

// At start. running: the version this computer runs. last: the one it ran when this last looked ('' never, then the
// version What's new kept, if any). seen: the tips acknowledged. Returns what to keep (last becomes running) and the ids
// an update brought: unseen tips newer than last, up to running. A first start (no last) brings none, so a new
// install gets the once-a-day pace, not every tip at once.
export function tipsStart({ tips = TIPS, running, last = '', seen = [] }) {
  if (!running) return { last, fresh: [] };
  const have = new Set(seen);
  const fresh = last ? tips.filter((t) => t.version && cmpVersion(t.version, last) > 0 && cmpVersion(t.version, running) <= 0 && !have.has(t.id)).map((t) => t.id) : [];
  return { last: running, fresh };
}

// Whether the deck shows by itself now: 'update' (an update brought tips not seen yet), 'daily' (a tip not seen yet,
// once a day), or ''. on: the setting. day: today's date ('2026-12-08'); lastDay: the day it last showed by itself,
// '' never; a first start counts today as shown, so day one brings nothing.
export function autoDue({ on = true, fresh = [], unseen = 0, day, lastDay = '', first = false }) {
  if (!on || first) return '';
  if (fresh.length) return 'update';
  return unseen && lastDay !== day ? 'daily' : '';
}

// The rule a release follows (test/tip-deck.test.mjs): the middle number of version has a tip, or a line in NO_TIP.
// Returns '' when it is kept, or what is missing.
export function tipRule(version, tips = TIPS, noTip = NO_TIP) {
  const newest = tips.reduce((m, t) => (t.version && cmpVersion(t.version, m) > 0 ? t.version : m), '0.0.0');
  if (cmpVersion(minor(version) + '.0', minor(newest) + '.0') <= 0 || noTip[minor(version)]) return '';
  return `${version} is a new feature release (${minor(version)}), but the newest tip is from ${newest}. Add a tip for what it brought to TIPS in tips.mjs, or a line for '${minor(version)}' in NO_TIP saying why it has none.`;
}
