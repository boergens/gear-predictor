// The app's data. The account on the server is what counts; this browser keeps
// a copy (in localStorage, one JSON document per account) so pages open at
// once and an outing can be logged with a bad connection. sync.js works out
// what to upload; cloud.js does the talking.

import { DEFAULT_ACTIVITIES, DEFAULT_GEAR, PROFILES, SLOT_BY_ID } from './defaults.js';
import { ID_OK, flatten, newMeta, outgoing, settle, sortLists, stateFromRecords, track } from './sync.js';

const PREFIX = 'gearPredictor.v2.'; // + account id → { state, sync }
const USER_KEY = 'gearPredictor.user'; // who is signed in on this browser: { id, email }
export const SCHEMA = 1;

export function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID().slice(0, 13);
  return Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-4);
}

export function defaultState() {
  return sortLists({
    schema: SCHEMA,
    settings: {
      units: { temp: 'F', wind: 'mph' },
      runs: 'neutral',
      location: null,
      durationMin: 60,
      lastActivity: DEFAULT_ACTIVITIES[0].id,
    },
    activities: structuredClone(DEFAULT_ACTIVITIES),
    gear: structuredClone(DEFAULT_GEAR),
    entries: [],
    plan: null, // the last recommendation looked at, to pre-fill the log form
  });
}

// Make whatever was stored (or restored from a backup) safe to use.
export function normalize(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const state = { ...base, ...raw, schema: SCHEMA };
  state.settings = { ...base.settings, ...(raw.settings || {}) };
  state.settings.units = { ...base.settings.units, ...(raw.settings?.units || {}) };
  if (!Array.isArray(state.activities) || !state.activities.length) state.activities = base.activities;
  if (!Array.isArray(state.gear)) state.gear = base.gear;
  if (!Array.isArray(state.entries)) state.entries = [];
  const hasId = (x) => x && typeof x.id === 'string' && ID_OK.test(x.id);
  state.activities = state.activities.filter((a) => hasId(a) && a.name).map((a) => ({ ...a, profile: PROFILES[a.profile] ? a.profile : 'mtb' }));
  state.gear = state.gear
    .filter((g) => hasId(g) && g.name && SLOT_BY_ID[g.slot])
    .map((g) => ({ ...g, warmth: Number.isFinite(Number(g.warmth)) ? Number(g.warmth) : 1, acts: Array.isArray(g.acts) ? g.acts : null }));
  state.entries = state.entries
    .filter(hasId)
    .map((e) => ({
      effort: 0,
      notes: '',
      acclimF: null,
      ...e,
      gear: Array.isArray(e.gear) ? e.gear : [],
      weather: e.weather && typeof e.weather === 'object' ? e.weather : {},
      comfort: { overall: e.comfort?.overall ?? null, zones: { ...(e.comfort?.zones || {}) } },
    }));
  if (!state.activities.some((a) => a.id === state.settings.lastActivity)) state.settings.lastActivity = state.activities[0].id;
  const plan = state.plan;
  const planOk = plan && typeof plan === 'object' && Array.isArray(plan.gear) && Number.isFinite(plan.startMs) && state.activities.some((a) => a.id === plan.activity);
  if (!planOk) state.plan = null;
  return state;
}

const listeners = new Set(); // redraw
const changeListeners = new Set(); // something needs uploading
let saveFailed = false;
let flat = new Map(); // the records as of the last save, to see what a change touched

function save() {
  if (!store.userId) return;
  try {
    localStorage.setItem(PREFIX + store.userId, JSON.stringify({ state: store.state, sync: store.meta }));
    saveFailed = false;
  } catch (err) {
    console.warn('Could not save to this browser.', err);
    saveFailed = true;
  }
}

function load(text) {
  const saved = JSON.parse(text);
  if (!saved?.state) return false;
  store.state = normalize(saved.state);
  store.meta = { ...newMeta(), ...(saved.sync || {}) };
  flat = flatten(store.state);
  return true;
}

export const store = {
  state: defaultState(),
  meta: newMeta(),
  userId: null,
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  onChange(fn) {
    changeListeners.add(fn);
  },
  // Change the state inside `fn`, then save, note what to upload, and redraw.
  commit(fn, { silent = false } = {}) {
    fn(this.state);
    const tracked = track(this.meta, flat, this.state, Date.now());
    flat = tracked.flat;
    save();
    if (tracked.changed) for (const l of changeListeners) l();
    if (!silent) for (const l of listeners) l(this.state);
  },
  get saveFailed() {
    return saveFailed;
  },
  // How many records still have to be uploaded.
  get pending() {
    return Object.keys(this.meta.dirty).length;
  },
  replace(next) {
    this.commit((s) => {
      for (const k of Object.keys(s)) delete s[k];
      Object.assign(s, normalize(next));
    });
  },

  // Open the copy this browser keeps for an account. False: there is none.
  // A browser keeps one account's copy; anybody else's is removed.
  open(userId) {
    this.userId = userId;
    this.state = defaultState();
    this.meta = newMeta();
    flat = new Map();
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const key = localStorage.key(i);
        if (key?.startsWith(PREFIX) && key !== PREFIX + userId) localStorage.removeItem(key);
      }
      const text = localStorage.getItem(PREFIX + userId);
      return text ? load(text) : false;
    } catch (err) {
      console.warn('The copy kept in this browser could not be read.', err);
      return false;
    }
  },
  // First visit on this device: start from everything the server has, or,
  // for a brand-new account, from the standard gear list (and upload that).
  begin(response) {
    if (response.rev === 0 && !response.records.length) {
      this.state = defaultState();
      this.meta = newMeta();
      flat = track(this.meta, new Map(), this.state, Date.now()).flat;
    } else {
      const built = stateFromRecords(response.records);
      this.state = sortLists(normalize(built.state));
      this.meta = { ...built.meta, cursor: response.rev };
      flat = flatten(this.state);
    }
    save();
  },
  // Another tab of this browser saved: take over what it wrote.
  reload(text) {
    try {
      if (load(text)) for (const l of listeners) l(this.state, { remote: true });
    } catch {
      /* half-written or foreign value: keep what we have */
    }
  },
  outgoing() {
    return outgoing(this.meta, flat);
  },
  // Take in the server's answer to a sync; redraw if it brought anything new.
  settle(response, sent) {
    const result = settle(this.meta, this.state, response, sent);
    if (result.adopted) {
      this.state = sortLists(normalize(this.state));
      flat = flatten(this.state);
    }
    save();
    if (result.adopted) for (const l of listeners) l(this.state, { remote: true });
    return result;
  },
  // Forget the account on this browser (sign-out).
  close() {
    try {
      if (this.userId) localStorage.removeItem(PREFIX + this.userId);
    } catch {
      /* storage unavailable */
    }
    this.userId = null;
    this.state = defaultState();
    this.meta = newMeta();
    flat = new Map();
  },
  storageKey() {
    return this.userId ? PREFIX + this.userId : null;
  },
};

// Who was signed in here last, so the app can open offline with its copy.
export function rememberUser(user) {
  try {
    if (user) localStorage.setItem(USER_KEY, JSON.stringify({ id: user.id, email: user.email }));
    else localStorage.removeItem(USER_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function rememberedUser() {
  try {
    const user = JSON.parse(localStorage.getItem(USER_KEY));
    return user && typeof user.id === 'string' && typeof user.email === 'string' ? user : null;
  } catch {
    return null;
  }
}

// Ask the browser not to evict the data when storage runs low. Browsers decide
// by themselves (no prompt in Chrome, a prompt in Firefox); harmless if refused.
export function requestPersistence() {
  try {
    navigator.storage?.persist?.();
  } catch {
    /* not supported */
  }
}

// ---------- small helpers used by the views ----------

export const gearMap = (state) => new Map(state.gear.map((g) => [g.id, g]));
export const activityName = (state, id) => state.activities.find((a) => a.id === id)?.name || 'Unknown activity';
export const appliesTo = (item, activityId) => item.acts == null || item.acts.includes(activityId);

export function lastEntryFor(state, activityId) {
  let best = null;
  for (const e of state.entries) {
    if (e.activity !== activityId) continue;
    if (!best || (e.start ?? 0) > (best.start ?? 0)) best = e;
  }
  return best;
}

export function gearUseCount(state, gearId) {
  return state.entries.reduce((n, e) => n + (e.gear.includes(gearId) ? 1 : 0), 0);
}

// A new activity dresses like an existing kind, so it starts with that kind's gear.
export function addActivity(state, name, profile) {
  const activity = { id: newId(), name: name.trim(), profile, created: Date.now() };
  const model = state.activities.find((a) => a.profile === profile);
  state.activities.push(activity);
  if (model) for (const g of state.gear) if (g.acts?.includes(model.id)) g.acts.push(activity.id);
  return activity;
}

// Merge a backup into the current data: entries and gear by id, newest wins.
export function mergeBackup(state, incoming) {
  const other = normalize(incoming);
  let added = 0;
  const have = new Map(state.entries.map((e) => [e.id, e]));
  for (const e of other.entries) {
    const mine = have.get(e.id);
    if (!mine) {
      state.entries.push(e);
      added++;
    } else if ((e.updatedAt ?? 0) > (mine.updatedAt ?? 0)) Object.assign(mine, e);
  }
  for (const g of other.gear) if (!state.gear.some((x) => x.id === g.id)) state.gear.push(g);
  for (const a of other.activities) if (!state.activities.some((x) => x.id === a.id)) state.activities.push(a);
  return added;
}
