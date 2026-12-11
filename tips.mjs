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
  { id: 'agent-stops', version: '1.349.0', cat: 'Agents', icon: '🚦', title: 'Hard stops an agent may pass',
    text: 'In an agent\'s Edit setup, at Decides, except the hard stops, tick what its runs may do without you, like pushing its branch and opening pull requests. Merging still waits.',
    where: '#tabAgents', shot: { at: '#list .ag-form', open: 'agentStops', ring: '#list [data-pass="push"]' } },
  { id: 'read-any', version: '1.344.0', cat: 'Voice', icon: '🔊', title: 'Read aloud',
    text: 'Hear what needs you, what each turn did, or every reply; the line shows in the talk drawer. 🎙▾ > Recent announcements lists the last 5 with Again and Open.',
    where: '#talkBtn', shot: { at: '#talkRead', open: 'recent', ring: '' } },
  { id: 'talk-and-read-aloud', version: '1.344.0', cat: 'Voice', icon: '🎙', title: 'Talk to Docket',
    text: 'Hold the talk key and say what you want, several things at once if you like; Docket reads it back and acts on your yes. 🎙▾ > Listening options sets how much is read back.',
    where: '#talkBtn', shot: { at: '#talkMenu, #talkMenu .tp-sub-menu:not([hidden])', open: 'listen', ring: '#talkMenu [data-talk-sub="listen"]' } },
  { id: 'agent-runs', version: '1.348.0', cat: 'Agents', icon: '🧑‍💼', title: 'Agent runs in the list',
    text: 'Each agent run carries its agent\'s icon (set in its Setup > Edit setup) and waits in ⏰ Schedules & Agents. Drag one into a group and that agent\'s later runs go there too.',
    where: '#list', shot: { at: '#list', open: 'agentRuns', ring: '#list .gsec[data-gid="__sched"]' } },
  { id: 'schedules', version: '1.341.0', cat: 'Agents', icon: '📅', title: 'Schedules',
    text: 'A schedule starts a session at set times, like a nightly report; Run now starts it at once. Schedules you turn off wait in an Off fold at the end of the list, closed until you open it.',
    where: '#tabAgents', shot: { at: '#list', open: 'agents', ring: '#list .sched-fold' } },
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
  { id: 'pause-all', version: '1.335.0', cat: 'Sessions', icon: '⏸', title: 'Pause all, stay awake',
    text: '⏸ stops every working session on every desk; Resume all picks them up. ☕ beside 🎙 keeps the computer awake while sessions work; click it to turn that off.',
    where: '#pauseBtn', shot: { at: '#pauseBtn, #awakeInd', open: 'awake', ring: '#awakeInd' } },
  { id: 'usage', version: '1.334.0', cat: 'Costs', icon: '📈', title: 'AI Usage and budgets',
    text: '☰ > Gauges > AI Usage charts what the AI cost and opens with Ways to save, priced a week. A desk\'s daily budget stops sessions there; its weekly spend review says which savings are worth it.',
    where: 'menu:gauges', shot: { at: 'body', open: 'usage', ring: '' } },
  { id: 'restarts', version: '1.332.0', cat: 'Setup', icon: '♻', title: 'Keeps itself running',
    text: 'Docket restarts if it stops or freezes, and rolls back an update that won\'t start. Where GitHub or Git is blocked, it updates from a signed archive.',
    where: 'menu:about', shot: { at: 'menu:about' } },
  { id: 'dots', version: '1.331.0', cat: 'Sessions', icon: '●', title: 'Read a row at a glance',
    text: 'The dot is blue while a session works, orange when it waits on you, green when done. Group headers count each kind, even folded; rest on +n to see the rest.',
    where: '#list', shot: { at: '#list', ring: '' } },
  { id: 'github-per-repo', version: '1.330.0', cat: 'Desks', icon: '🔑', title: 'GitHub and Azure DevOps',
    text: 'Docket offers to connect the code host a desk\'s folders use. With several GitHub accounts, each repo uses the one named like its owner.' },
  { id: 'autopilot-rules', version: '1.329.0', cat: 'Agents', icon: '✈', title: 'Autopilot',
    text: '✈ can start suggested sessions, archive finished ones and nudge stalled plan tasks. Each stays off until you turn it on.',
    where: '#apBtn', shot: { at: '#apMenu', open: 'autopilot' } },
  { id: 'cloud-check', version: '1.325.0', cat: 'Agents', icon: '☁', title: 'Agents in the cloud',
    text: 'An agent can run on Anthropic\'s cloud with this computer off. Docket warns what won\'t work there, and a risky step waits for you.',
    where: '#tabAgents' },
  // labs:end
  { id: 'agent-triggers', version: '1.324.0', cat: 'Agents', icon: '⚡', title: 'Agents that react',
    text: 'Give an agent a ⚡ job and it runs when a pull request\'s checks finish or a file changes.',
    where: '#tabAgents', shot: { at: '#list .pt-row', open: 'agent', ring: '' } },
  { id: 'details', version: '1.318.0', cat: 'Sessions', icon: '📎', title: 'The details panel',
    text: 'On the right: the open session\'s cost, files, pull requests, branches and jobs. Its files open here, and sound files play.',
    where: '#secToggles', shot: { at: '#tasksBody .gsec:has(+ .file-row), #tasksBody .file-row', open: 'files', ring: '' } },
  { id: 'zoom', version: '1.312.0', cat: 'Setup', icon: '🔍', title: 'Zoom',
    text: '− and + beside the gauges, or Ctrl with + − 0, size Docket from 50% to 200%.',
    where: '#zoomCtl', shot: { at: '#zoomCtl' } },
  { id: 'plans', version: '1.311.0', cat: 'Plans', icon: '📋', title: 'Plans for bigger work',
    text: '⋯ > Use a plan for this work splits the job into tasks, each run by its own session. Its badge shows when the plan stalls or needs you, and Docket nudges a stalled plan.',
    where: '#secToggles [data-sec="plan"]', shot: { at: '#tasksBody .plan', open: 'plan', ring: '' } },
  { id: 'summary-view', version: '1.343.0', cat: 'Sessions', icon: '🗂', title: 'Summary tray',
    text: '✉ Summary at the top opens a tray of cards from every desk: what each session did and needs, to answer, merge or ✓ there. Under the box, Summary asks a session where it stands.',
    where: '#sumTop', shot: { at: '#sumTray', open: 'summary', ring: '' } },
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
  { id: 'remote-desks', version: '1.289.0', cat: 'Desks', icon: '📡', title: 'Remote desks',
    text: 'Use a desk on another office computer, or share one from here; each link needs a code and an Allow. Sessions can hand work across, and the files it makes open here.',
    where: 'menu:desks' },
  // labs:end
  { id: 'copy-desk', version: '1.286.0', cat: 'Desks', icon: '⧉', title: 'New desks',
    text: '☰ > Desks > Manage can copy a desk\'s setup, set one up from your company\'s page, or make a bare Vanilla desk for clean tests. Older Claude Code sessions can be brought in too.',
    where: 'menu:desks', shot: { at: '#dlg .dlg', open: 'manage', ring: '[data-shot-ring]' } },
  { id: 'inspector', version: '1.281.0', cat: 'Desks', icon: '🔍', title: 'The desk Inspector',
    text: 'What every session on a desk starts with: instructions, hooks, skills, connectors and allow rules in plain words. Turn off connectors a desk doesn\'t use.',
    where: 'menu:desks', shot: { at: '#profilePage', open: 'inspector', ring: '' } },
  { id: 'sites', version: '1.271.0', cat: 'Desks', icon: '🌐', title: 'A browser per desk',
    text: 'Sessions browse with the desk\'s own saved sign-ins. 🌐 lists them and blinks when a session needs you to sign in.',
    where: '#sitesBtn', shot: { at: '#dlg .dlg', open: 'sites', ring: '' } },
  { id: 'terminal-menus', version: '1.268.0', cat: 'Sessions', icon: '⌨', title: 'Slash commands work',
    text: 'Type /model, /mcp, /permissions and the other Claude Code commands in the box; each opens Docket\'s own view.',
    where: '#input', shot: { at: '#dlg .dlg', open: 'slash', ring: '' } },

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
  { id: 'queue', cat: 'Sessions', icon: '🚦', title: 'Queue mode',
    text: '☰ > Docket settings > Queue mode caps how many sessions work at once, with a lower cap on battery. What you type and the open session go first.',
    where: 'menu:settings', shot: { at: 'menu:settings', ring: '#ctx [data-mact="queue"]' } },
  { id: 'help-key', cat: 'Setup', icon: '?', title: 'Hover anything, or press ?',
    text: 'Rest the pointer on any button to see what it does. ? lists every control and shortcut.',
    where: 'menu:helps', shot: { at: '#dlg .dlg', open: 'help', ring: '' } },
  { id: 'desks', cat: 'Desks', icon: '🗄', title: 'Desks keep work apart',
    text: 'Each desk has its own sign-in, settings, folders and sessions: one per company, client or project. Switch with the tabs or Alt+1 to 9.',
    where: '#clients', shot: { at: '#clients', ring: '' } },
  { id: 'permissions', cat: 'Safety', icon: '🔒', title: 'How much may it do?',
    text: 'The choice under the box sets what a session does without asking: Ask before acting, Accept edits, Auto or Bypass.',
    where: '#cPerm', shot: { at: '#cPerm' } },
  { id: 'setup-sync', cat: 'Setup', icon: '💼', title: 'Take your setup along',
    text: 'Export desks, schedules and settings to another computer, or keep them in a cloud folder. ☰ > Docket settings > Setup.',
    where: 'menu:settings', shot: { at: 'menu:settings>myprofile', ring: '#ctx [data-mact="psync"]' } },
  { id: 'shift', cat: 'Costs', icon: '⚙', title: 'Shift',
    text: 'New sessions start on the cheapest model and move up by themselves when the work needs it.',
    where: '#cModel', shot: { at: '#cModel', open: 'shift' } },
];

// Versions with no tip of their own, each with why. The key is the middle number's release, as '1.299'.
export const NO_TIP = {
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
