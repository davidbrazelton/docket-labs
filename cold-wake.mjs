// Waking a big session whose cache has gone cold (#1677). A message to an idle Claude session whose prompt cache has
// expired loads its whole conversation again at the cache-write price before any work happens: about $1 or more on
// Opus for 150k tokens. Plan coordinators are handed to a fresh session by Docket for this (plan-driver.mjs RESTART);
// any other session gets an offer when the person presses Send: start fresh with a handoff (Docket writes the brief
// from the session's last reply, as asking the old session would pay the reload), or continue here. Never forced.
import { RESTART } from './plan-driver.mjs';

// minTokens: the conversation this big or bigger is offered a fresh start (the cold restart of a coordinator).
// freshTokens: about what a fresh session from a short brief writes to its cache in its first turn (its rules, tools
// and the brief), for the cost shown beside the reload's.
export const COLD_WAKE = { minTokens: RESTART.coldTokens, freshTokens: 30000 };

// Whether to offer a fresh start before this message goes in: { due, why }, why naming what decided it. on: the desk's
// setting (coldWakeOffer, on unless false). status: the live session's, or '' for one not running (a cold one Docket
// resumes). tokens, lastReplyAt, cacheTtl (seconds): its last reply's (sessionStats). asked: it waits on the user (an
// open question, a form, a last reply that asks), so the message is most likely the answer. busy: anything is on its
// way to it or running in it. openPrs: its open pull requests, in review. coordinates: it coordinates a plan (Docket
// restarts those itself). holdsTask: it works a plan task, which a new session would have to take over.
export function coldWake({ on = true, engine = 'claude', status = '', tokens = 0, lastReplyAt = 0, cacheTtl = 300, now = Date.now(),
  asked = false, busy = false, openPrs = 0, coordinates = false, holdsTask = false, cfg = COLD_WAKE } = {}) {
  const no = (why) => ({ due: false, why });
  if (!on) return no('off');
  if ((engine || 'claude') !== 'claude') return no('engine');
  if (status && status !== 'idle' && status !== 'ended') return no('working');
  if (busy) return no('busy');
  if (!tokens || !lastReplyAt) return no('unknown');
  if (tokens < cfg.minTokens) return no('small');
  if (now - lastReplyAt < (cacheTtl || 300) * 1000) return no('warm');
  if (coordinates) return no('coordinator');
  if (holdsTask) return no('task');
  if (asked) return no('asked');
  if (openPrs > 0) return no('pr');
  return { due: true, why: 'cold' };
}

// What the cache write of tokens costs at a model's rates (costs.mjs modelRates), in dollars: the 1-hour cache's price
// when the session's cache lasts an hour, else the 5-minute one's, and the long-prompt price past its mark. null when
// the model has no rates.
export function writeCost(tokens, rates, cacheTtl = 300) {
  if (!rates) return null;
  if (rates.longPromptOver && tokens > rates.longPromptOver) rates = { ...rates, ...rates.longPrompt };
  const per = cacheTtl >= 3600 ? rates.cacheWrite1h ?? rates.cacheWrite5m : rates.cacheWrite5m;
  return per == null ? null : Math.round(tokens * per / 1e6 * 100) / 100;
}

// A session getting expensive to talk to (#1832): past minTokens, every reply re-reads the whole conversation from the
// cache, so once its work is done its chat shows what each reply costs, against a fresh start of freshTokens. A dismissed band comes back
// once the conversation has grown another step.
// From 250K, as most smaller chats end before a fresh start pays off (#1897). freshTokens: what a step of a fresh session
// reads, about its measured first call (COLD_WAKE's is only what it writes to its cache; the rest is there already).
export const PRICEY = { minTokens: 250000, step: 100000, freshTokens: 60000 };
// What one reply's read of tokens from the cache costs at a model's rates, in dollars (to a tenth of a cent), the
// long-prompt price past its mark; null when the model has no rates.
export function readCost(tokens, rates) {
  if (!rates) return null;
  if (rates.longPromptOver && tokens > rates.longPromptOver) rates = { ...rates, ...rates.longPrompt };
  return rates.cacheRead == null ? null : Math.round(tokens * rates.cacheRead / 1e6 * 1000) / 1000;
}

// The offer the page shows: the conversation's size, the reload's rough cost and a fresh start's, and how long ago the
// cache ran out.
export function coldOffer({ tokens, lastReplyAt, cacheTtl = 300, rates, model = '', now = Date.now(), cfg = COLD_WAKE }) {
  return { tokens, model, cacheTtl, reload: writeCost(tokens, rates, cacheTtl), fresh: writeCost(cfg.freshTokens, rates, cacheTtl),
    coldSince: lastReplyAt + cacheTtl * 1000, idleMs: Math.max(0, now - lastReplyAt) };
}

const k = (n) => `${Math.round(n / 1000)}k`;
const clip = (s, n) => { s = String(s || '').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
// What the fresh session is told with the person's message (for Claude only; the chat shows only the message): where
// the work came from, the old session's first ask and last reply as Docket's brief, and where its full conversation is.
export function freshContext({ oldTitle = '', oldId = '', tokens = 0, firstAsk = '', lastReply = '', file = '' } = {}) {
  return `(From Docket: this session continues the work of the session "${oldTitle || 'Session'}" (id ${oldId}). Its conversation had grown to about ${k(tokens)} tokens and its prompt cache had expired, so the user chose to start fresh here rather than load it all again. The message above is the user's next message for that work. Docket wrote this brief from that session, without asking it.

What that session was first asked:

${clip(firstAsk, 2000) || '(not known)'}

Its last reply:

${clip(lastReply, 4000) || '(none)'}
${file ? `\nIts whole conversation is in ${file}: read only the parts you need, if the brief leaves something unclear. ` : '\n'}Check the folder's files and git state for where the work stands before you change anything.)`;
}
