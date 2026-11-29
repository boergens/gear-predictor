// "What should I wear?" — pick the activity and when, see the forecast, the
// recommended outfit, why, and the closest past outings.

import { h, chips, select, field, put } from '../dom.js';
import { store, gearMap, activityName } from '../store.js';
import { EFFORT_LEVELS, ZONES } from '../defaults.js';
import { buildModel, recommendWith, sunOf, condOf, cheatSheet } from '../model.js';
import { loadForecast, conditionsFor, acclimationFor } from '../weather.js';
import {
  fmtTemp, fmtWind, fmtDay, fmtTime, tempOut, windOut, skyWord, rainWord, toLocalInput, fromLocalInput,
} from '../units.js';
import { app } from '../app.js';
import { outfitText, comfortBadge, weatherLine, locationPicker, conditionInputs } from './shared.js';

const HOUR = 3600e3;
const DURATIONS = [30, 45, 60, 90, 120, 180, 240, 300];

const ui = {
  activity: null,
  when: 0, // hours from now, or 'custom'
  customMs: null,
  durationMin: null,
  effort: 0,
  override: {}, // conditions typed by hand, on top of the forecast
  adjusting: false,
  changingPlace: false,
  sheetOpen: false,
  wx: { key: null, status: 'idle', series: null, error: '', at: 0 },
};

function ensureWeather(loc) {
  if (!loc) {
    ui.wx = { key: null, status: 'none', series: null, error: '', at: 0 };
    return;
  }
  const key = `${loc.lat.toFixed(3)},${loc.lon.toFixed(3)}`;
  const same = ui.wx.key === key;
  if (same && (ui.wx.status === 'loading' || ui.wx.status === 'error')) return;
  if (same && ui.wx.status === 'ready' && Date.now() - ui.wx.at < 15 * 60e3) return;
  ui.wx = { key, status: 'loading', series: same ? ui.wx.series : null, error: '', at: 0 };
  loadForecast(loc).then(
    (series) => {
      if (ui.wx.key !== key) return;
      ui.wx = { key, status: 'ready', series, error: '', at: Date.now() };
      app.rerender();
    },
    (err) => {
      if (ui.wx.key !== key) return;
      ui.wx = { key, status: 'error', series: null, error: err.message, at: 0 };
      app.rerender();
    },
  );
}

const startOf = () => (ui.when === 'custom' ? ui.customMs ?? Date.now() : Date.now() + ui.when * HOUR);

function whenText(startMs, durationMin) {
  const end = startMs + durationMin * 60e3;
  const sameDay = new Date(startMs).toDateString() === new Date().toDateString();
  return `${sameDay ? 'today' : fmtDay(startMs)} ${fmtTime(startMs)}–${fmtTime(end)}`;
}

// A plan is "pending" once its time has passed and nothing was logged for it.
export function pendingPlan(state) {
  const p = state.plan;
  if (!p) return null;
  const now = Date.now();
  if (p.startMs + p.durationMin * 60e3 > now || now - p.startMs > 36 * HOUR) return null;
  if (state.entries.some((e) => e.activity === p.activity && (e.start ?? 0) >= p.startMs - 2 * HOUR)) return null;
  return p;
}

function rememberPlan(state, startMs, rec) {
  if (pendingPlan(state)) return;
  const plan = { activity: ui.activity, startMs: Math.round(startMs / 300e3) * 300e3, durationMin: ui.durationMin, effort: ui.effort, gear: rec.outfit };
  const old = state.plan;
  const same = old && old.activity === plan.activity && old.startMs === plan.startMs && old.durationMin === plan.durationMin && old.effort === plan.effort && old.gear.join() === plan.gear.join();
  if (!same) store.commit((s) => { s.plan = { ...plan, at: Date.now() }; }, { silent: true });
}

// ---------- pieces ----------

function banner(state, plan) {
  return h(
    'section',
    { class: 'card banner' },
    h('p', null, h('strong', null, `How was the ${activityName(state, plan.activity).toLowerCase()}?`), ` You looked at what to wear for ${whenText(plan.startMs, plan.durationMin)}.`),
    h(
      'div',
      { class: 'row' },
      h('button', { type: 'button', class: 'btn primary', onClick: () => app.go('log', { plan: true }) }, 'Log how it felt'),
      h('button', { type: 'button', class: 'btn ghost', onClick: () => store.commit((s) => { s.plan = null; }) }, "Didn't go"),
    ),
  );
}

function controls(state) {
  const whenOptions = [
    { id: 0, label: 'Now' },
    { id: 1, label: 'In 1 h' },
    { id: 2, label: 'In 2 h' },
    { id: 3, label: 'In 3 h' },
    { id: 'custom', label: 'Pick a time' },
  ];
  return h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, 'What are you doing?'),
    chips({
      label: 'Activity',
      options: state.activities.map((a) => ({ id: a.id, label: a.name })),
      value: ui.activity,
      onPick: (id) => {
        ui.activity = id;
        store.commit((s) => { s.settings.lastActivity = id; });
      },
    }),
    h('h3', { class: 'sub' }, 'When'),
    chips({
      label: 'Start',
      options: whenOptions,
      value: ui.when,
      onPick: (id) => {
        ui.when = id;
        if (id === 'custom' && ui.customMs == null) ui.customMs = Math.ceil((Date.now() + 4 * HOUR) / HOUR) * HOUR;
        app.rerender();
      },
    }),
    ui.when === 'custom'
      ? field(
          'Start time',
          h('input', {
            type: 'datetime-local',
            value: toLocalInput(ui.customMs),
            onChange: (e) => {
              const ms = fromLocalInput(e.target.value);
              if (ms != null) ui.customMs = ms;
              app.rerender();
            },
          }),
        )
      : null,
    h(
      'div',
      { class: 'grid2' },
      field(
        'How long',
        select(
          DURATIONS.map((m) => ({ id: m, label: m < 60 ? `${m} min` : `${m / 60} h` })),
          ui.durationMin,
          (v) => { ui.durationMin = Number(v); app.rerender(); },
        ),
      ),
      h(
        'div',
        { class: 'field' },
        h('span', { class: 'field-label' }, 'Effort'),
        chips({ label: 'Effort', small: true, options: EFFORT_LEVELS.map((e) => ({ id: e.value, label: e.label })), value: ui.effort, onPick: (v) => { ui.effort = v; app.rerender(); } }),
      ),
    ),
  );
}

const adjustForm = (w, units) =>
  conditionInputs(w, units, (patch) => {
    Object.assign(ui.override, patch);
    app.rerender();
  });

function conditionsCard(state, startMs, auto, w, acclimF) {
  const { settings } = state;
  const units = settings.units;
  const loc = settings.location;
  const edited = Object.values(ui.override).some((v) => v !== undefined);
  const body = [];

  if (!loc || ui.changingPlace) {
    body.push(
      h('p', null, loc ? `Currently: ${loc.name}.` : 'Tell the app where you ride so it can look up the forecast.'),
      locationPicker(() => { ui.changingPlace = false; ui.override = {}; }),
      loc ? h('button', { type: 'button', class: 'link', onClick: () => { ui.changingPlace = false; app.rerender(); } }, 'Keep the current place') : null,
    );
  }

  let needManual = !loc;
  if (loc && ui.wx.status === 'loading' && !ui.wx.series) body.push(h('p', { class: 'muted' }, 'Getting the forecast…'));
  if (loc && ui.wx.status === 'error') {
    needManual = true;
    body.push(
      h('p', { class: 'error' }, `${ui.wx.error} You can type the conditions in below.`),
      h('button', { type: 'button', class: 'btn ghost', onClick: () => { ui.wx.status = 'idle'; app.rerender(); } }, 'Try again'),
    );
  }
  if (loc && ui.wx.status === 'ready' && !auto) {
    needManual = true;
    body.push(h('p', { class: 'muted' }, 'There is no forecast for that time (it reaches about a week ahead). Type the conditions in below.'));
  }

  if (w.tempF != null) {
    const facts = [];
    if (w.windMph != null) facts.push(`Wind ${fmtWind(w.windMph, units)}${auto?.gustMph != null && ui.override.windMph === undefined && auto.gustMph >= w.windMph + 8 ? `, gusts ${Math.round(windOut(auto.gustMph, units))}` : ''}`);
    const sky = skyWord(w);
    if (sky) facts.push(sky[0].toUpperCase() + sky.slice(1));
    if (w.wet != null) {
      const pop = auto?.pop != null && ui.override.wet === undefined && w.wet < 0.2 && auto.pop >= 30 ? ` (${Math.round(auto.pop)}% chance of rain)` : '';
      const word = rainWord(w.wet);
      facts.push(word[0].toUpperCase() + word.slice(1) + pop);
    }
    if (auto?.humidity != null) facts.push(`Humidity ${Math.round(auto.humidity)}%`);
    body.push(
      h(
        'div',
        { class: 'wx' },
        h('div', { class: 'wx-temp' }, fmtTemp(w.tempF, units, true)),
        h('ul', { class: 'wx-facts' }, facts.map((f) => h('li', null, f))),
      ),
    );
    if (auto && ui.override.tempF === undefined && Math.abs(auto.tempEndF - auto.tempStartF) >= 4) {
      body.push(h('p', { class: 'note' }, `${fmtTemp(auto.tempStartF, units)} at the start, ${fmtTemp(auto.tempEndF, units)} by the end.`));
    }
    const meta = [];
    if (loc) meta.push(loc.name);
    meta.push(whenText(startMs, ui.durationMin));
    if (acclimF != null) meta.push(`last two weeks averaged ${fmtTemp(acclimF, units)}`);
    if (edited) meta.push('edited by hand');
    body.push(h('p', { class: 'muted small' }, meta.join(' · ')));
  }

  if (ui.adjusting || needManual) body.push(adjustForm(w, units));

  const links = [];
  if (!needManual) links.push(h('button', { type: 'button', class: 'link', onClick: () => { ui.adjusting = !ui.adjusting; app.rerender(); } }, ui.adjusting ? 'Done adjusting' : 'Adjust conditions'));
  if (edited && auto) links.push(h('button', { type: 'button', class: 'link', onClick: () => { ui.override = {}; ui.adjusting = false; app.rerender(); } }, 'Back to the forecast'));
  if (loc && !ui.changingPlace) links.push(h('button', { type: 'button', class: 'link', onClick: () => { ui.changingPlace = true; app.rerender(); } }, 'Change place'));
  if (links.length) body.push(h('div', { class: 'row links' }, links));

  return h('section', { class: 'card' }, h('h2', { class: 'card-title' }, 'Conditions'), body);
}

const names = (items) => items.map((g) => g.name).join(' + ');

function whyText(state, rec, cond) {
  const units = state.settings.units;
  const label = {
    wind: () => 'wind',
    sun: () => 'sun',
    wet: () => 'rain',
    acclim: (d) => (d < 0 ? 'still used to warmer days' : 'already used to the cold'),
    effort: (d) => (d < 0 ? 'easy effort' : 'hard effort'),
  };
  // Whole degrees that add up: round the two temperatures, then hand the
  // difference out to the parts, largest leftovers first.
  const air = Math.round(tempOut(cond.tempF, units));
  const feels = Math.round(tempOut(rec.feels.tempF, units));
  const raw = rec.feels.parts.map((p) => (units.temp === 'C' ? (p.deltaF * 5) / 9 : p.deltaF));
  const whole = raw.map((v) => Math.trunc(v));
  let left = feels - air - whole.reduce((sum, v) => sum + v, 0);
  const order = raw.map((v, i) => ({ i, rest: v - whole[i] })).sort((x, y) => (left > 0 ? y.rest - x.rest : x.rest - y.rest));
  for (let k = 0; left !== 0 && k < order.length; k++) {
    whole[order[k].i] += Math.sign(left);
    left -= Math.sign(left);
  }
  const parts = rec.feels.parts
    .map((p, i) => ({ key: p.key, d: whole[i] }))
    .filter((p) => p.d !== 0)
    .map((p) => `${label[p.key](p.d)} ${p.d > 0 ? '+' : '−'}${Math.abs(p.d)}°`);
  const act = activityName(state, ui.activity).toLowerCase();
  let text = `Dressed as for ${feels}° on a calm, grey day: ${air}° in the air`;
  text += parts.length ? `, ${parts.join(', ')}.` : '.';
  const n = rec.historyCount;
  const outings = (k) => `${k} logged ${k === 1 ? 'outing' : 'outings'}`;
  let basis;
  if (rec.confidence === 'none') basis = `Nothing logged for ${act} yet, so this is a general guideline. It adapts as you log.`;
  else if (rec.confidence === 'low') basis = `You have ${outings(n)} for ${act}, none in conditions like these, so this extends the trend from them.`;
  else basis = `Based on your ${outings(n)} for ${act}, ${rec.similarCount} in similar conditions.`;
  return [text, basis];
}

function recommendation(state, rec, cond) {
  const pill = {
    none: ['General guideline', 'pill-none'],
    low: ['Extrapolated from your log', 'pill-low'],
    medium: ['From your log', 'pill-mid'],
    high: ['From your log', 'pill-high'],
  }[rec.confidence];
  const rows = ZONES.map((z) => {
    const zr = rec.zones[z.id];
    const worn = zr.items.length ? names(zr.items) : 'Nothing extra';
    return h(
      'li',
      { class: zr.items.length ? '' : 'empty' },
      h('span', { class: 'zone' }, z.label),
      h('span', { class: 'items' }, worn, zr.alt ? h('span', { class: 'alt' }, ` or ${zr.alt.items.length ? names(zr.alt.items).toLowerCase() : 'nothing'}`) : null),
    );
  });
  const [why, basis] = whyText(state, rec, cond);
  return h(
    'section',
    { class: 'card rec' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title' }, 'Wear this'), h('span', { class: `pill ${pill[1]}` }, pill[0])),
    rec.minimal ? h('p', { class: 'note' }, 'Summer rules: wear as little as you can.') : null,
    h('ul', { class: 'outfit' }, rows),
    h('p', { class: 'why' }, why),
    h('p', { class: 'muted small' }, basis),
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary', onClick: () => app.go('log', { plan: true }) }, 'Log this outing')),
  );
}

function diffText(entry, cond, units) {
  const c = condOf(entry);
  const out = [];
  const dT = c.tempF - cond.tempF;
  const shown = Math.abs(Math.round(units.temp === 'C' ? (dT * 5) / 9 : dT));
  out.push(shown < 1 ? 'same temperature' : `${shown}° ${dT > 0 ? 'warmer' : 'colder'} than this`);
  if (c.windMph != null && cond.windMph != null && Math.abs(c.windMph - cond.windMph) >= 6) out.push(c.windMph > cond.windMph ? 'windier' : 'calmer');
  if (Math.abs(c.sun - cond.sun) >= 0.4) out.push(c.sun > cond.sun ? 'sunnier' : 'less sun');
  if ((c.wet >= 0.5) !== ((cond.wet ?? 0) >= 0.5)) out.push(c.wet >= 0.5 ? 'wet' : 'dry');
  return out.join(', ');
}

function matches(state, rec, cond) {
  if (!rec.matches.length) return null;
  const units = state.settings.units;
  const gearById = gearMap(state);
  return h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, 'Your closest past outings'),
    h(
      'ul',
      { class: 'matches' },
      rec.matches.map(({ entry, sim }) => {
        const zoneNotes = Object.entries(entry.comfort.zones || {})
          .filter(([, v]) => v != null && v !== entry.comfort.overall)
          .map(([z, v]) => comfortBadge(v, `${ZONES.find((x) => x.id === z)?.label || z}: `));
        return h(
          'li',
          { class: sim >= 0.35 ? 'close' : 'far' },
          h(
            'div',
            { class: 'match-head' },
            h('strong', null, entry.start != null ? fmtDay(entry.start) : 'No date'),
            h('span', { class: 'muted' }, weatherLine(entry.weather, units)),
          ),
          h('div', { class: 'match-gear' }, outfitText(entry.gear, gearById)),
          h('div', { class: 'badges' }, comfortBadge(entry.comfort.overall), zoneNotes),
          h('div', { class: 'muted small' }, diffText(entry, cond, units), entry.notes ? ` · “${entry.notes}”` : ''),
        );
      }),
    ),
  );
}

function sheet(state, acclimF) {
  const units = state.settings.units;
  const gearById = gearMap(state);
  const temps = units.temp === 'C' ? [20, 17, 14, 11, 8, 5, 2, -1, -4].map((c) => (c * 9) / 5 + 32) : [70, 65, 60, 55, 50, 45, 40, 35, 30];
  const body = ui.sheetOpen
    ? h(
        'table',
        { class: 'sheet' },
        h('tbody', null, cheatSheet(state, ui.activity, { acclimF }, temps).map((row) => h('tr', null, h('th', { scope: 'row' }, fmtTemp(row.tempF, units)), h('td', null, outfitText(row.rec.outfit, gearById))))),
      )
    : null;
  return h(
    'details',
    { class: 'card', open: ui.sheetOpen, onToggle: (e) => { if (e.target.open !== ui.sheetOpen) { ui.sheetOpen = e.target.open; app.rerender(); } } },
    h('summary', null, `Cheat sheet: ${activityName(state, ui.activity).toLowerCase()} by temperature`),
    h('p', { class: 'muted small' }, 'Light wind, some sun, dry, normal effort, at your current acclimation.'),
    body,
  );
}

export function render(root) {
  const state = store.state;
  const { settings } = state;
  if (!state.activities.some((a) => a.id === ui.activity)) ui.activity = settings.lastActivity;
  if (ui.durationMin == null) ui.durationMin = settings.durationMin;
  ensureWeather(settings.location);

  const startMs = startOf();
  const series = ui.wx.series;
  const auto = series ? conditionsFor(series, startMs, ui.durationMin) : null;
  const acclimF = series ? acclimationFor(series, startMs) : null;
  const w = { ...(auto || {}) };
  for (const [k, v] of Object.entries(ui.override)) if (v !== undefined) w[k] = v;

  const pending = pendingPlan(state);
  put(root, pending ? banner(state, pending) : null, controls(state), conditionsCard(state, startMs, auto, w, acclimF));

  if (w.tempF != null) {
    const cond = { tempF: w.tempF, windMph: w.windMph ?? null, sun: sunOf(w), wet: w.wet ?? 0, acclimF, effort: ui.effort };
    const rec = recommendWith(buildModel(state, ui.activity), cond);
    rememberPlan(state, startMs, rec);
    put(root, recommendation(state, rec, cond), matches(state, rec, cond), sheet(state, acclimF));
  } else if (settings.location && ui.wx.status === 'loading') {
    put(root, h('section', { class: 'card' }, h('p', { class: 'muted' }, 'The recommendation appears once the forecast is in.')));
  }

  put(
    root,
    h('p', { class: 'foot' }, h('a', { href: 'https://open-meteo.com/', target: '_blank', rel: 'noopener' }, 'Weather data by Open-Meteo.com'), ' (CC BY 4.0).'),
  );
}
