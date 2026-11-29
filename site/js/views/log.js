// Record an outing: activity, when, weather (looked up), what was worn, how it
// felt. Everything is pre-filled as far as possible so the usual case is:
// tap how it felt, tap Save.

import { h, chips, select, field, toast, put } from '../dom.js';
import { store, lastEntryFor, appliesTo, newId, requestPersistence, activityName } from '../store.js';
import { COMFORT_LEVELS, EFFORT_LEVELS, ZONES, SLOT_BY_ID, SLOTS } from '../defaults.js';
import { loadSeriesFor, conditionsFor, acclimationFor } from '../weather.js';
import { fmtTemp, toLocalInput, fromLocalInput } from '../units.js';
import { app } from '../app.js';
import { weatherLine, locationPicker, conditionInputs } from './shared.js';
import { pendingPlan } from './today.js';

const DURATIONS = [20, 30, 45, 60, 75, 90, 120, 150, 180, 240, 300, 360];
const round1 = (v) => (v == null ? null : Math.round(v * 10) / 10);

let draft = null;
let lookup = 0; // only the latest weather lookup may write into the draft

export const hasDraft = () => draft != null;

export function open(params = {}) {
  const state = store.state;
  if (params.entryId) {
    const e = state.entries.find((x) => x.id === params.entryId);
    if (e) {
      draft = { ...structuredClone(e), editing: true, wx: 'kept', gearTouched: true, errors: [], confirmDelete: false };
      return;
    }
  }
  // "Log this outing" passes the plan on; opening the Log tab by itself still
  // picks up an outing that was planned and whose time has passed.
  const plan = params.plan ? state.plan : pendingPlan(state);
  const activity = plan?.activity || state.settings.lastActivity;
  const last = lastEntryFor(state, activity);
  const durationMin = plan?.durationMin || last?.durationMin || state.settings.durationMin;
  const fiveMin = (ms) => Math.round(ms / 300e3) * 300e3;
  draft = {
    id: null,
    editing: false,
    activity,
    start: fiveMin(plan ? plan.startMs : Date.now() - durationMin * 60e3),
    durationMin,
    effort: plan?.effort ?? 0,
    weather: {},
    acclimF: null,
    gear: [...(plan?.gear || last?.gear || [])],
    gearFrom: plan ? 'plan' : last ? 'last' : null,
    gearTouched: false,
    comfort: { overall: null, zones: {} },
    notes: '',
    wx: 'idle',
    wxError: '',
    showZones: false,
    showAllGear: false,
    errors: [],
  };
  fetchWeather();
}

async function fetchWeather() {
  const loc = store.state.settings.location;
  if (!loc) {
    draft.wx = 'noplace';
    return;
  }
  const mine = ++lookup;
  const d = draft;
  d.wx = 'loading';
  try {
    const series = await loadSeriesFor(loc, d.start, d.durationMin);
    if (mine !== lookup || d !== draft) return;
    const c = conditionsFor(series, d.start, d.durationMin);
    if (c) {
      d.weather = {
        tempF: round1(c.tempF),
        feelsF: round1(c.feelsF),
        humidity: round1(c.humidity),
        windMph: round1(c.windMph),
        gustMph: round1(c.gustMph),
        cloud: round1(c.cloud),
        isDay: c.isDay,
        wet: Math.round(c.wet * 100) / 100,
        source: 'open-meteo',
      };
      d.wx = 'auto';
    } else d.wx = 'missing';
    d.acclimF = round1(acclimationFor(series, d.start));
  } catch (err) {
    if (mine !== lookup || d !== draft) return;
    d.wx = 'error';
    d.wxError = err.message;
  }
  app.rerender();
}

function timeChanged() {
  // typed weather is kept; looked-up weather follows the new time
  if (draft.wx !== 'manual' && draft.wx !== 'kept') fetchWeather();
  app.rerender();
}

function setActivity(id) {
  draft.activity = id;
  if (!draft.gearTouched && !draft.editing) {
    const state = store.state;
    const plan = state.plan?.activity === id ? state.plan : null;
    const last = lastEntryFor(state, id);
    draft.gear = [...(plan?.gear || last?.gear || [])];
    draft.gearFrom = plan ? 'plan' : last ? 'last' : null;
  }
  app.rerender();
}

function save() {
  const d = draft;
  d.errors = [];
  if (d.weather.tempF == null) d.errors.push('Add the temperature: without it this outing cannot be matched to future days.');
  if (d.comfort.overall == null) d.errors.push('Say how it felt.');
  if (d.start == null) d.errors.push('Set when it was.');
  if (d.errors.length) {
    app.rerender();
    document.querySelector('.errors')?.scrollIntoView({ block: 'center' });
    return;
  }
  const now = Date.now();
  const zones = Object.fromEntries(Object.entries(d.comfort.zones).filter(([, v]) => v != null));
  const entry = {
    id: d.id || newId(),
    activity: d.activity,
    start: d.start,
    durationMin: d.durationMin,
    effort: d.effort,
    weather: { ...d.weather },
    acclimF: d.acclimF ?? null,
    place: d.place ?? store.state.settings.location?.name ?? null,
    gear: [...d.gear],
    comfort: { overall: d.comfort.overall, zones },
    notes: (d.notes || '').trim(),
    createdAt: d.createdAt || now,
    updatedAt: now,
  };
  const editing = d.editing;
  draft = null;
  store.commit((s) => {
    const i = s.entries.findIndex((e) => e.id === entry.id);
    if (i >= 0) s.entries[i] = entry;
    else s.entries.push(entry);
    s.settings.lastActivity = entry.activity;
    if (!editing) s.settings.durationMin = entry.durationMin;
    if (s.plan?.activity === entry.activity) s.plan = null;
  }, { silent: true });
  requestPersistence();
  toast(editing ? 'Changes saved.' : 'Saved. It now counts towards your recommendations.');
  app.go('history');
}

// ---------- pieces ----------

function weatherSection(state) {
  const d = draft;
  const units = state.settings.units;
  const loc = state.settings.location;
  const out = [];
  const setManual = (patch) => {
    for (const [k, v] of Object.entries(patch)) d.weather[k] = v === undefined ? null : v;
    d.weather.source = 'manual';
    d.wx = 'manual';
    app.rerender();
  };
  const form = () => conditionInputs(d.weather, units, setManual);
  const lookAgain = h('button', { type: 'button', class: 'link', onClick: () => { fetchWeather(); app.rerender(); } }, 'Look it up again');

  if (d.wx === 'loading') out.push(h('p', { class: 'muted' }, 'Looking up the weather for that time…'));
  else if (d.wx === 'auto' || d.wx === 'kept') {
    out.push(
      h('p', { class: 'wx-line' }, weatherLine(d.weather, units)),
      h(
        'p',
        { class: 'muted small' },
        d.wx === 'auto' ? `Looked up for ${loc?.name || 'your place'}.` : d.weather.source === 'import' ? 'From your spreadsheet.' : d.weather.source === 'manual' ? 'Typed by hand.' : 'As recorded.',
        d.acclimF != null ? ` The two weeks before averaged ${fmtTemp(d.acclimF, units)}.` : '',
      ),
      h('div', { class: 'row links' }, h('button', { type: 'button', class: 'link', onClick: () => { d.wx = 'manual'; app.rerender(); } }, 'Edit'), d.wx === 'kept' && loc ? lookAgain : null),
    );
  } else {
    if (d.wx === 'noplace') out.push(h('p', { class: 'muted' }, 'No place set, so the weather cannot be looked up. Type it in, or set a place:'), locationPicker(() => fetchWeather()));
    if (d.wx === 'error') out.push(h('p', { class: 'error' }, `${d.wxError} Type the weather in instead.`));
    if (d.wx === 'missing') out.push(h('p', { class: 'muted' }, 'No weather on record for that time. Type it in.'));
    out.push(form());
    if (loc && d.wx !== 'noplace') out.push(h('div', { class: 'row links' }, lookAgain));
  }
  return h('section', { class: 'card' }, h('h2', { class: 'card-title' }, 'Weather'), out);
}

function gearSection(state) {
  const d = draft;
  const toggle = (id) => {
    d.gear = d.gear.includes(id) ? d.gear.filter((g) => g !== id) : [...d.gear, id];
    d.gearTouched = true;
    d.gearFrom = null;
    app.rerender();
  };
  const slotOrder = Object.fromEntries(SLOTS.map((s, i) => [s.id, i]));
  const groups = ZONES.map((z) => {
    const items = state.gear
      .filter((g) => SLOT_BY_ID[g.slot].zone === z.id)
      .filter((g) => d.gear.includes(g.id) || (!g.hidden && (d.showAllGear || appliesTo(g, d.activity))))
      .sort((a, b) => slotOrder[a.slot] - slotOrder[b.slot] || a.warmth - b.warmth);
    if (!items.length) return null;
    return h(
      'div',
      { class: 'zone-group' },
      h('span', { class: 'field-label' }, z.label),
      chips({ label: z.label, multi: true, small: true, options: items.map((g) => ({ id: g.id, label: g.name })), value: d.gear, onPick: toggle }),
    );
  });
  const plan = state.plan?.activity === d.activity ? state.plan : null;
  const last = lastEntryFor(state, d.activity);
  const fill = (ids, from) => {
    d.gear = [...ids];
    d.gearFrom = from;
    d.gearTouched = true;
    app.rerender();
  };
  const hiddenCount = state.gear.filter((g) => !g.hidden && !appliesTo(g, d.activity)).length;
  const from = { plan: 'Filled in from the recommendation. Change whatever was different.', last: `Filled in from your last ${activityName(state, d.activity).toLowerCase()}. Change whatever was different.` }[d.gearFrom];
  return h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, 'What you wore'),
    from ? h('p', { class: 'muted small' }, from) : null,
    groups,
    h(
      'div',
      { class: 'row links' },
      plan && d.gearFrom !== 'plan' ? h('button', { type: 'button', class: 'link', onClick: () => fill(plan.gear, 'plan') }, 'As recommended') : null,
      last && d.gearFrom !== 'last' && !d.editing ? h('button', { type: 'button', class: 'link', onClick: () => fill(last.gear, 'last') }, 'Same as last time') : null,
      d.gear.length ? h('button', { type: 'button', class: 'link', onClick: () => fill([], null) }, 'Clear') : null,
      hiddenCount ? h('button', { type: 'button', class: 'link', onClick: () => { d.showAllGear = !d.showAllGear; app.rerender(); } }, d.showAllGear ? 'Only gear for this activity' : 'Show all gear') : null,
      h('button', { type: 'button', class: 'link', onClick: () => app.go('gear') }, 'Add or edit gear'),
    ),
  );
}

function comfortSection() {
  const d = draft;
  const options = COMFORT_LEVELS.map((l) => ({ id: l.value, label: l.label, cls: `comfort${l.value}` }));
  const zoneRows = d.showZones
    ? ZONES.map((z) =>
        h(
          'div',
          { class: 'zone-rate' },
          h('span', { class: 'field-label' }, z.label),
          chips({
            label: `${z.label} felt`,
            small: true,
            cls: 'comfort-chips',
            options: COMFORT_LEVELS.map((l) => ({ id: l.value, label: l.short, title: l.label, cls: `comfort${l.value}` })),
            value: d.comfort.zones[z.id] ?? null,
            // tapping the chosen one again clears it: "same as overall"
            onPick: (v) => { d.comfort.zones[z.id] = d.comfort.zones[z.id] === v ? null : v; app.rerender(); },
          }),
        ),
      )
    : null;
  const rated = Object.values(d.comfort.zones).filter((v) => v != null).length;
  return h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, 'How it felt'),
    chips({ label: 'Overall comfort', cls: 'comfort-chips', options, value: d.comfort.overall, onPick: (v) => { d.comfort.overall = v; app.rerender(); } }),
    h(
      'button',
      { type: 'button', class: 'link', 'aria-expanded': d.showZones ? 'true' : 'false', onClick: () => { d.showZones = !d.showZones; app.rerender(); } },
      d.showZones ? 'Hide body parts' : rated ? `Body parts (${rated} rated)` : 'One part felt different? Rate body parts',
    ),
    d.showZones ? h('p', { class: 'muted small' }, 'Only rate the parts that differed from the overall feeling, e.g. cold hands on an otherwise fine ride.') : null,
    zoneRows,
  );
}

export function render(root) {
  if (!draft) open();
  const state = store.state;
  const d = draft;
  if (!state.activities.some((a) => a.id === d.activity)) d.activity = state.settings.lastActivity;

  put(
    root,
    h('h1', { class: 'page-title' }, d.editing ? 'Edit outing' : 'Log an outing'),
    h(
      'section',
      { class: 'card' },
      h('h2', { class: 'card-title' }, 'Activity'),
      chips({ label: 'Activity', options: state.activities.map((a) => ({ id: a.id, label: a.name })), value: d.activity, onPick: setActivity }),
      h(
        'div',
        { class: 'grid2 from-top' },
        field(
          'Started',
          h('input', {
            type: 'datetime-local',
            value: d.start != null ? toLocalInput(d.start) : '',
            onChange: (e) => {
              const ms = fromLocalInput(e.target.value);
              if (ms == null) return;
              d.start = ms;
              delete d.timeGuessed;
              timeChanged();
            },
          }),
          d.timeGuessed ? 'The spreadsheet had no time of day; noon was assumed.' : null,
        ),
        field(
          'How long',
          select(
            [
              // imported rows may have no duration; don't pretend they do
              ...(d.durationMin == null ? [{ id: '', label: 'Not recorded' }] : []),
              ...[...new Set([...DURATIONS, d.durationMin].filter(Boolean))].sort((a, b) => a - b).map((m) => ({ id: m, label: m < 60 ? `${m} min` : `${Math.round((m / 60) * 100) / 100} h` })),
            ],
            d.durationMin ?? '',
            (v) => { d.durationMin = v === '' ? null : Number(v); timeChanged(); },
          ),
        ),
      ),
      h('span', { class: 'field-label' }, 'Effort'),
      chips({ label: 'Effort', small: true, options: EFFORT_LEVELS.map((e) => ({ id: e.value, label: e.label })), value: d.effort, onPick: (v) => { d.effort = v; app.rerender(); } }),
    ),
    weatherSection(state),
    gearSection(state),
    comfortSection(),
    h(
      'section',
      { class: 'card' },
      field('Notes (optional)', h('textarea', { rows: '2', value: d.notes || '', placeholder: 'Route, anything unusual…', onInput: (e) => { d.notes = e.target.value; } })),
    ),
    d.errors.length ? h('div', { class: 'errors', role: 'alert' }, d.errors.map((e) => h('p', null, e))) : null,
    h(
      'div',
      { class: 'row savebar' },
      h('button', { type: 'button', class: 'btn primary big', onClick: save }, d.editing ? 'Save changes' : 'Save outing'),
      h('button', { type: 'button', class: 'btn ghost', onClick: () => { const back = d.editing ? 'history' : 'today'; draft = null; app.go(back); } }, d.editing ? 'Cancel' : 'Discard'),
      d.editing && !d.confirmDelete ? h('button', { type: 'button', class: 'btn ghost danger', onClick: () => { d.confirmDelete = true; app.rerender(); } }, 'Delete') : null,
      d.editing && d.confirmDelete
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn danger',
              onClick: () => {
                const id = d.id;
                draft = null;
                store.commit((s) => { s.entries = s.entries.filter((e) => e.id !== id); }, { silent: true });
                toast('Outing deleted.');
                app.go('history');
              },
            },
            'Really delete',
          )
        : null,
    ),
  );
}
