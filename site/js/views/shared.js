// Pieces used by more than one view.

import { h, chips, field, toast } from '../dom.js';
import { ZONES, SLOT_BY_ID, comfortLabel } from '../defaults.js';
import { store } from '../store.js';
import { searchPlaces, locateMe } from '../weather.js';
import { fmtTemp, fmtWind, skyWord, rainWord, tempOut, tempIn, windOut, windIn, windUnit } from '../units.js';
import { app } from '../app.js';

// "Long sleeves + Base layer · Shorts + Knee warmers · …", in body order.
export function outfitByZone(gearIds, gearById) {
  const out = [];
  for (const z of ZONES) {
    const items = (gearIds || []).map((id) => gearById.get(id)).filter((g) => g && SLOT_BY_ID[g.slot]?.zone === z.id);
    if (items.length) out.push({ zone: z, items });
  }
  return out;
}

export function outfitText(gearIds, gearById) {
  const parts = outfitByZone(gearIds, gearById).map((p) => p.items.map((g) => g.name).join(' + '));
  return parts.length ? parts.join(' · ') : 'Nothing recorded';
}

export function comfortBadge(value, prefix = '') {
  if (value == null) return h('span', { class: 'badge badge-none' }, `${prefix}Not rated`);
  const v = Math.max(-2, Math.min(2, Math.round(value)));
  return h('span', { class: `badge comfort${v}` }, `${prefix}${comfortLabel(v)}`);
}

export function weatherLine(weather, units) {
  if (!weather || weather.tempF == null) return 'No weather recorded';
  const parts = [fmtTemp(weather.tempF, units, true)];
  if (weather.windMph != null) parts.push(`wind ${fmtWind(weather.windMph, units)}`);
  const sky = skyWord(weather);
  if (sky) parts.push(sky);
  if (weather.wet != null && weather.wet >= 0.2) parts.push(rainWord(weather.wet));
  return parts.join(' · ');
}

// Search box + "use my location". Calls onPicked() after saving the place.
const picker = { query: '', results: null, busy: false, error: '' };

export function locationPicker(onPicked) {
  const pick = (loc) => {
    store.commit((s) => {
      s.settings.location = { name: loc.name, lat: loc.lat, lon: loc.lon };
    });
    picker.results = null;
    picker.query = '';
    picker.error = '';
    onPicked?.();
  };
  const search = async () => {
    if (!picker.query.trim() || picker.busy) return;
    picker.busy = true;
    picker.error = '';
    app.rerender();
    try {
      picker.results = await searchPlaces(picker.query);
      if (!picker.results.length) picker.error = 'No place found by that name.';
    } catch (err) {
      picker.error = err.message;
    }
    picker.busy = false;
    app.rerender();
  };
  const mine = async () => {
    picker.busy = true;
    picker.error = '';
    app.rerender();
    try {
      const loc = await locateMe();
      picker.busy = false;
      pick(loc);
      toast('Using your current location.');
    } catch (err) {
      picker.error = err.message;
      picker.busy = false;
      app.rerender();
    }
  };
  return h(
    'div',
    { class: 'picker' },
    h(
      'form',
      { class: 'row', onSubmit: (e) => { e.preventDefault(); search(); } },
      h('input', {
        type: 'search',
        name: 'place',
        placeholder: 'City or town',
        'aria-label': 'City or town',
        value: picker.query,
        autocomplete: 'off',
        onInput: (e) => { picker.query = e.target.value; },
      }),
      h('button', { type: 'submit', class: 'btn', disabled: picker.busy }, picker.busy ? 'Looking…' : 'Search'),
      h('button', { type: 'button', class: 'btn ghost', disabled: picker.busy, onClick: mine }, 'Use my location'),
    ),
    picker.error ? h('p', { class: 'error' }, picker.error) : null,
    picker.results?.length
      ? chips({
          label: 'Places found',
          options: picker.results.map((r, i) => ({ id: i, label: r.name })),
          value: null,
          onPick: (i) => pick(picker.results[i]),
        })
      : null,
  );
}

// Temperature, wind, sky and rain typed by hand. `set` receives a patch in the
// app's own units ({ tempF, windMph, cloud, isDay, wet }); undefined = cleared.
export function conditionInputs(w, units, set) {
  const num = (value, onValue, props) =>
    h('input', {
      type: 'number',
      inputmode: 'decimal',
      value: value == null ? '' : Math.round(value),
      ...props,
      onChange: (e) => onValue(e.target.value === '' ? null : Number(e.target.value)),
    });
  const sky = w.isDay === 0 ? 'dark' : w.cloud == null ? null : w.cloud < 35 ? 'sun' : w.cloud < 75 ? 'mixed' : 'cloud';
  const rain = w.wet == null ? null : w.wet >= 0.6 ? 'rain' : w.wet >= 0.2 ? 'drizzle' : 'dry';
  return h(
    'div',
    { class: 'adjust' },
    h(
      'div',
      { class: 'grid2' },
      field(`Temperature (°${units.temp})`, num(w.tempF == null ? null : tempOut(w.tempF, units), (v) => set({ tempF: v == null ? undefined : tempIn(v, units) }), { step: '1' })),
      field(`Wind (${windUnit(units)})`, num(w.windMph == null ? null : windOut(w.windMph, units), (v) => set({ windMph: v == null ? undefined : windIn(v, units) }), { min: '0', step: '1' })),
    ),
    h('span', { class: 'field-label' }, 'Sky'),
    chips({
      label: 'Sky',
      small: true,
      options: [
        { id: 'sun', label: 'Sunny' },
        { id: 'mixed', label: 'Partly cloudy' },
        { id: 'cloud', label: 'Overcast' },
        { id: 'dark', label: 'Dark' },
      ],
      value: sky,
      onPick: (id) => set(id === 'dark' ? { isDay: 0 } : { isDay: 1, cloud: { sun: 10, mixed: 50, cloud: 90 }[id] }),
    }),
    h('span', { class: 'field-label' }, 'Rain'),
    chips({
      label: 'Rain',
      small: true,
      options: [
        { id: 'dry', label: 'Dry' },
        { id: 'drizzle', label: 'Drizzle' },
        { id: 'rain', label: 'Rain' },
      ],
      value: rain,
      onPick: (id) => set({ wet: { dry: 0, drizzle: 0.4, rain: 1 }[id] }),
    }),
  );
}
