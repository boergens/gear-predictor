// Settings: units, place, activities, and the gear list with its warmth numbers.

import { h, chips, select, field, toast, put } from '../dom.js';
import { store, newId, addActivity, gearUseCount, defaultState } from '../store.js';
import { ZONES, SLOTS, SLOT_BY_ID, PROFILES } from '../defaults.js';
import { app } from '../app.js';
import { locationPicker } from './shared.js';
import { guessSlot } from '../importer.js';

const ui = {
  openItem: null,
  changingPlace: false,
  confirmReset: false,
  newGear: { name: '', slot: 'outer', warmth: 1, slotPicked: false },
  newActivity: { name: '', profile: 'road' },
};

const WARMTHS = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];
const fmtWarmth = (w) => (Number.isInteger(w) ? String(w) : w.toFixed(1));

function youCard(state) {
  const { settings } = state;
  const set = (fn) => store.commit((s) => fn(s.settings));
  return h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, 'You'),
    h('span', { class: 'field-label' }, 'Units'),
    h(
      'div',
      { class: 'row' },
      chips({ label: 'Temperature unit', small: true, options: [{ id: 'F', label: '°F' }, { id: 'C', label: '°C' }], value: settings.units.temp, onPick: (v) => set((x) => { x.units.temp = v; }) }),
      chips({ label: 'Wind unit', small: true, options: [{ id: 'mph', label: 'mph' }, { id: 'kmh', label: 'km/h' }], value: settings.units.wind, onPick: (v) => set((x) => { x.units.wind = v; }) }),
    ),
    h('span', { class: 'field-label' }, 'Compared with other people, I run'),
    chips({
      label: 'I run',
      small: true,
      options: [{ id: 'cold', label: 'Cold' }, { id: 'neutral', label: 'About average' }, { id: 'hot', label: 'Hot' }],
      value: settings.runs,
      onPick: (v) => set((x) => { x.runs = v; }),
    }),
    h('p', { class: 'muted small' }, 'Only shifts the starting guideline. Your logged outings matter more.'),
    h('span', { class: 'field-label' }, 'Place for the weather'),
    settings.location && !ui.changingPlace
      ? h('div', { class: 'row' }, h('span', null, settings.location.name), h('button', { type: 'button', class: 'link', onClick: () => { ui.changingPlace = true; app.rerender(); } }, 'Change'))
      : [locationPicker(() => { ui.changingPlace = false; }), settings.location ? h('button', { type: 'button', class: 'link', onClick: () => { ui.changingPlace = false; app.rerender(); } }, 'Keep the current place') : null],
  );
}

function activitiesCard(state) {
  const profiles = Object.entries(PROFILES).map(([id, p]) => ({ id, label: p.label }));
  const counts = new Map();
  for (const e of state.entries) counts.set(e.activity, (counts.get(e.activity) || 0) + 1);
  const add = () => {
    const name = ui.newActivity.name.trim();
    if (!name) return;
    store.commit((s) => { addActivity(s, name, ui.newActivity.profile); });
    ui.newActivity.name = '';
    toast(`Added ${name}.`);
    app.rerender();
  };
  return h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, 'Activities'),
    h('p', { class: 'muted small' }, '"Dresses like" sets the starting guideline for an activity before it has history of its own.'),
    h(
      'ul',
      { class: 'plain' },
      state.activities.map((a) => {
        const n = counts.get(a.id) || 0;
        return h(
          'li',
          { class: 'act-row' },
          h('input', { type: 'text', value: a.name, 'aria-label': 'Activity name', onChange: (e) => { const v = e.target.value.trim(); if (v) store.commit((s) => { s.activities.find((x) => x.id === a.id).name = v; }); else app.rerender(); } }),
          select(profiles, a.profile, (v) => store.commit((s) => { s.activities.find((x) => x.id === a.id).profile = v; }), { 'aria-label': `${a.name} dresses like` }),
          n
            ? h('span', { class: 'muted small' }, `${n} logged`)
            : state.activities.length > 1
              ? h('button', { type: 'button', class: 'link danger', onClick: () => store.commit((s) => { s.activities = s.activities.filter((x) => x.id !== a.id); for (const g of s.gear) if (g.acts) g.acts = g.acts.filter((id) => id !== a.id); if (s.settings.lastActivity === a.id) s.settings.lastActivity = s.activities[0].id; if (s.plan?.activity === a.id) s.plan = null; }) }, 'Remove')
              : null,
        );
      }),
    ),
    h(
      'form',
      { class: 'act-row add', onSubmit: (e) => { e.preventDefault(); add(); } },
      h('input', { type: 'text', placeholder: 'New activity, e.g. Gravel', 'aria-label': 'New activity name', value: ui.newActivity.name, onInput: (e) => { ui.newActivity.name = e.target.value; } }),
      select(profiles, ui.newActivity.profile, (v) => { ui.newActivity.profile = v; }, { 'aria-label': 'New activity dresses like' }),
      h('button', { type: 'submit', class: 'btn' }, 'Add'),
    ),
  );
}

function gearRow(state, g) {
  const open = ui.openItem === g.id;
  const edit = (fn) => store.commit((s) => { const item = s.gear.find((x) => x.id === g.id); fn(item); delete item.review; });
  const step = (d) => edit((item) => { item.warmth = Math.max(0, Math.min(6, Math.round((item.warmth + d) * 2) / 2)); });
  const scope = g.acts == null ? 'all' : g.acts.map((id) => state.activities.find((a) => a.id === id)?.name).filter(Boolean).join(', ') || 'no activity';
  const row = h(
    'div',
    { class: 'gear-row' },
    h(
      'button',
      { type: 'button', class: 'gear-name', 'aria-expanded': open ? 'true' : 'false', onClick: () => { ui.openItem = open ? null : g.id; app.rerender(); } },
      h('span', { class: g.hidden ? 'struck' : '' }, g.name),
      g.review ? h('span', { class: 'badge badge-warn' }, 'check warmth') : null,
      g.hidden ? h('span', { class: 'badge badge-none' }, 'hidden') : null,
      h('span', { class: 'muted small' }, g.acts == null ? '' : scope),
    ),
    h(
      'div',
      { class: 'stepper', role: 'group', 'aria-label': `Warmth of ${g.name}` },
      h('button', { type: 'button', 'aria-label': 'Less warm', disabled: g.warmth <= 0, onClick: () => step(-0.5) }, '−'),
      h('output', null, fmtWarmth(g.warmth)),
      h('button', { type: 'button', 'aria-label': 'Warmer', disabled: g.warmth >= 6, onClick: () => step(0.5) }, '+'),
    ),
  );
  if (!open) return h('li', null, row);
  const used = gearUseCount(state, g.id);
  const toggleAct = (id) =>
    edit((item) => {
      const current = item.acts == null ? state.activities.map((a) => a.id) : item.acts;
      const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
      item.acts = next.length === state.activities.length ? null : next;
    });
  return h(
    'li',
    { class: 'open' },
    row,
    h(
      'div',
      { class: 'gear-detail' },
      field('Name', h('input', { type: 'text', value: g.name, onChange: (e) => { const v = e.target.value.trim(); if (v) edit((item) => { item.name = v; }); else app.rerender(); } })),
      field('Worn as', select(SLOTS.map((s) => ({ id: s.id, label: `${ZONES.find((z) => z.id === s.zone).label}: ${s.label}` })), g.slot, (v) => edit((item) => { item.slot = v; }))),
      h('span', { class: 'field-label' }, 'Recommend it for'),
      chips({ label: 'Activities', small: true, multi: true, options: state.activities.map((a) => ({ id: a.id, label: a.name })), value: g.acts == null ? state.activities.map((a) => a.id) : g.acts, onPick: toggleAct }),
      g.review
        ? h(
            'p',
            { class: 'note' },
            'This came from an imported spreadsheet. Check where it is worn and how warm it is; until then it is not recommended. ',
            h('button', { type: 'button', class: 'link', onClick: () => edit(() => {}) }, 'These are right'),
          )
        : null,
      h(
        'div',
        { class: 'row links' },
        h('button', { type: 'button', class: 'link', onClick: () => edit((item) => { item.hidden = !item.hidden; }) }, g.hidden ? 'Recommend it again' : "Don't recommend it (hide)"),
        used
          ? h('span', { class: 'muted small' }, `Worn in ${used} logged ${used === 1 ? 'outing' : 'outings'}, so it can be hidden but not deleted.`)
          : h('button', { type: 'button', class: 'link danger', onClick: () => { ui.openItem = null; store.commit((s) => { s.gear = s.gear.filter((x) => x.id !== g.id); if (s.plan) s.plan.gear = s.plan.gear.filter((id) => id !== g.id); }); } }, 'Delete'),
      ),
    ),
  );
}

function gearCard(state) {
  const add = () => {
    const name = ui.newGear.name.trim();
    if (!name) return;
    store.commit((s) => { s.gear.push({ id: newId(), name, slot: ui.newGear.slot, warmth: Number(ui.newGear.warmth), acts: null }); });
    ui.newGear.name = '';
    ui.newGear.slotPicked = false;
    toast(`Added ${name}.`);
    app.rerender();
  };
  // While the name is typed, pre-select where such a thing is usually worn.
  const slotSelect = select(SLOTS.map((s) => ({ id: s.id, label: `${ZONES.find((z) => z.id === s.zone).label}: ${s.label}` })), ui.newGear.slot, (v) => { ui.newGear.slot = v; ui.newGear.slotPicked = true; }, { 'aria-label': 'Worn as' });
  const nameTyped = (e) => {
    ui.newGear.name = e.target.value;
    if (!ui.newGear.slotPicked && ui.newGear.name.trim()) {
      ui.newGear.slot = guessSlot(ui.newGear.name);
      slotSelect.value = ui.newGear.slot;
    }
  };
  return h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, 'Gear'),
    h('p', { class: 'muted small' }, 'Warmth is a rough score: 1 is about one light layer (arm warmers, a vest), 3 a proper winter piece. The recommendation adds up the scores per body part and matches them to what the weather asks for. Tap an item to rename it, limit it to some activities, or hide it.'),
    ZONES.map((z) => {
      const items = state.gear.filter((g) => SLOT_BY_ID[g.slot].zone === z.id);
      if (!items.length) return null;
      const order = Object.fromEntries(SLOTS.map((s, i) => [s.id, i]));
      items.sort((a, b) => order[a.slot] - order[b.slot] || a.warmth - b.warmth);
      return [h('h3', { class: 'sub' }, z.label), h('ul', { class: 'plain gear-list' }, items.map((g) => gearRow(state, g)))];
    }),
    h('h3', { class: 'sub' }, 'Add gear'),
    h(
      'form',
      { class: 'add-gear', onSubmit: (e) => { e.preventDefault(); add(); } },
      h('input', { type: 'text', placeholder: 'Name, e.g. Merino base layer', 'aria-label': 'New gear name', value: ui.newGear.name, onInput: nameTyped }),
      slotSelect,
      select(WARMTHS.map((w) => ({ id: w, label: `warmth ${fmtWarmth(w)}` })), ui.newGear.warmth, (v) => { ui.newGear.warmth = Number(v); }, { 'aria-label': 'Warmth' }),
      h('button', { type: 'submit', class: 'btn' }, 'Add'),
    ),
  );
}

function aboutCard(state) {
  return h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, 'Your data'),
    h('p', null, `${state.entries.length} ${state.entries.length === 1 ? 'outing' : 'outings'} logged. They are saved to your account and follow you to every device you sign in on. This device keeps a copy, so the app also works with a bad connection.`),
    store.saveFailed ? h('p', { class: 'error' }, 'This browser is blocking storage (private window?), so no copy is kept on this device. Changes still go to your account while you are online.') : null,
    h(
      'details',
      null,
      h('summary', null, 'How the recommendation works'),
      h('p', null, 'Each logged outing says: in this weather I wore this much on each body part, and it felt like this. From that the app estimates how much warmth each part really needed, and fits a line per activity through those estimates: needed warmth against temperature, wind, sun, rain, effort, and how warm the previous two weeks were (60° feels colder in October than in April).'),
      h('p', null, 'With no history the line is a general guideline. Every entry pulls it towards you, and outings in conditions close to today count the most. The outfit shown is the combination of your gear whose warmth scores add up closest to the estimate, preferring combinations you have actually worn.'),
    ),
    h(
      'div',
      { class: 'row' },
      ui.confirmReset
        ? [
            h('button', { type: 'button', class: 'btn danger', onClick: () => { ui.confirmReset = false; store.replace(defaultState()); toast('Everything was erased.'); } }, 'Really erase everything'),
            h('button', { type: 'button', class: 'btn ghost', onClick: () => { ui.confirmReset = false; app.rerender(); } }, 'Keep my data'),
          ]
        : h('button', { type: 'button', class: 'btn ghost danger', onClick: () => { ui.confirmReset = true; app.rerender(); } }, 'Erase everything'),
    ),
    ui.confirmReset ? h('p', { class: 'muted small' }, 'This erases every outing and puts gear, activities and settings back to the standard ones, in your account and on all your devices. The account itself stays; to remove that as well, use Delete account on the Account tab.') : null,
  );
}

export function render(root) {
  const state = store.state;
  put(root, h('h1', { class: 'page-title' }, 'Gear & settings'), youCard(state), gearCard(state), activitiesCard(state), aboutCard(state));
}
