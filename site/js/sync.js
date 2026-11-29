// Keeping this browser's copy and the account on the server in step.
//
// The state is cut into records: one per outing, gear item and activity, plus
// "settings" and "plan". Each has a key ("entry:abc") and its JSON text. After
// a local change the app compares the records with the previous picture and
// notes which ones differ ("dirty", with the time of the change). A sync
// uploads those and takes in what other devices changed. If two devices
// changed the same record, the later change wins.
//
// Everything here works on plain objects: no network, no page, no storage.

import { DEFAULT_ACTIVITIES, SLOTS } from './defaults.js';

const LISTS = { entry: 'entries', gear: 'gear', activity: 'activities' };
export const ID_OK = /^[A-Za-z0-9._-]{1,64}$/;
export const keyOf = (kind, id) => `${kind}:${id}`;
const splitKey = (key) => { const at = key.indexOf(':'); return [key.slice(0, at), key.slice(at + 1)]; };

// What is kept next to the state: where the last sync got to (cursor), what
// still has to be uploaded (dirty: key → time of change) and the time of the
// newest version seen of each record (known), so that a change made here is
// always later than the version it changed, whatever this device's clock says.
export const newMeta = () => ({ cursor: 0, dirty: {}, known: {} });

export function flatten(state) {
  const flat = new Map();
  flat.set('settings:main', JSON.stringify(state.settings));
  if (state.plan) flat.set('plan:main', JSON.stringify(state.plan));
  for (const [kind, list] of Object.entries(LISTS)) for (const item of state[list]) flat.set(keyOf(kind, item.id), JSON.stringify(item));
  return flat;
}

// After a local change: mark every record that differs from `before`.
// Returns the new picture and how many records changed.
export function track(meta, before, state, now) {
  const flat = flatten(state);
  let changed = 0;
  const stamp = (key) => {
    const at = Math.max(now, (meta.known[key] ?? 0) + 1);
    meta.dirty[key] = at;
    meta.known[key] = at;
    changed++;
  };
  for (const [key, text] of flat) if (before.get(key) !== text) stamp(key);
  for (const key of before.keys()) if (!flat.has(key)) stamp(key);
  return { flat, changed };
}

// The next upload: at most `max` records and roughly `maxChars` of JSON.
// `sent` remembers what went out, to settle the answer against.
export function outgoing(meta, flat, { max = 200, maxChars = 400_000 } = {}) {
  const changes = [];
  const sent = {};
  let size = 0;
  for (const [key, at] of Object.entries(meta.dirty)) {
    const text = flat.get(key);
    size += text ? text.length : 0;
    if (changes.length && (changes.length >= max || size > maxChars)) break;
    const [kind, id] = splitKey(key);
    changes.push(text == null ? { kind, id, updatedAt: at, deleted: true } : { kind, id, updatedAt: at, body: JSON.parse(text) });
    sent[key] = at;
  }
  return { changes, sent };
}

// Put one record into the state (body null: remove it).
export function applyRecord(state, kind, id, body) {
  if (kind === 'settings') {
    if (body) state.settings = body;
    return;
  }
  if (kind === 'plan') {
    state.plan = body || null;
    return;
  }
  const list = state[LISTS[kind]];
  if (!list) return;
  const at = list.findIndex((x) => x.id === id);
  if (!body) {
    if (at >= 0) list.splice(at, 1);
  } else if (at >= 0) list[at] = { ...body, id };
  else list.push({ ...body, id });
}

// Take in the server's answer to a sync. Changes `state` and `meta`.
//   - a record in the answer is newer than what the server had from us, or is
//     its version of something we uploaded that lost: adopt it, unless it was
//     changed here again in the meantime and that change is the later one;
//   - what we sent and is not in the answer was accepted.
export function settle(meta, state, response, sent = {}) {
  let adopted = 0;
  const answered = new Set();
  for (const rec of response.records || []) {
    const key = keyOf(rec.kind, rec.id);
    answered.add(key);
    const mine = meta.dirty[key];
    if (mine != null && mine !== sent[key] && mine > rec.updatedAt) continue;
    delete meta.dirty[key];
    meta.known[key] = Math.max(meta.known[key] ?? 0, rec.updatedAt);
    applyRecord(state, rec.kind, rec.id, rec.deleted ? null : rec.body);
    adopted++;
  }
  for (const [key, at] of Object.entries(sent)) if (!answered.has(key) && meta.dirty[key] === at) delete meta.dirty[key];
  // Records the server would not take stay on this device only; asking again would not help.
  const refused = response.refused || [];
  for (const r of refused) {
    const key = keyOf(r.kind, r.id);
    if (meta.dirty[key] === sent[key]) delete meta.dirty[key];
  }
  meta.cursor = response.rev;
  return { adopted, refused: refused.length };
}

// A state from nothing but the server's records (first sign-in on a device).
// Incomplete on purpose: store.normalize() fills in what is missing.
export function stateFromRecords(records) {
  const state = { activities: [], gear: [], entries: [], plan: null };
  const meta = newMeta();
  for (const rec of records) {
    meta.known[keyOf(rec.kind, rec.id)] = rec.updatedAt;
    if (!rec.deleted && rec.body) applyRecord(state, rec.kind, rec.id, rec.body);
  }
  return { state, meta };
}

// The same order on every device: activities and gear arrive from the server
// in no particular order, and the first activity is the default one.
export function sortLists(state) {
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const builtIn = new Map(DEFAULT_ACTIVITIES.map((a, i) => [a.id, i]));
  const rank = (a) => builtIn.get(a.id) ?? builtIn.size;
  state.activities.sort((a, b) => rank(a) - rank(b) || (a.created ?? 0) - (b.created ?? 0) || String(a.name).localeCompare(String(b.name)) || byId(a, b));
  const slot = new Map(SLOTS.map((s, i) => [s.id, i]));
  state.gear.sort((a, b) => slot.get(a.slot) - slot.get(b.slot) || a.warmth - b.warmth || String(a.name).localeCompare(String(b.name)) || byId(a, b));
  return state;
}
