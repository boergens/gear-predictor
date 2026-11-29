// Everything logged so far, plus the ways in and out: spreadsheet import,
// CSV export, backup and restore.

import { h, chips, select, field, toast, put, download } from '../dom.js';
import { store, gearMap, activityName, newId, mergeBackup, requestPersistence } from '../store.js';
import { ZONES, SLOT_BY_ID } from '../defaults.js';
import { parseTable, guessMapping, convertRows, entriesToCsv, FIELDS } from '../importer.js';
import { loadForecast, loadArchive, fillEntryFromSeries, entryGaps, PAST_DAYS } from '../weather.js';
import { fmtDay, fmtTime, fmtDuration } from '../units.js';
import { app } from '../app.js';
import { outfitText, comfortBadge, weatherLine } from './shared.js';

const DAY = 24 * 3600e3;
const ui = { filter: 'all', confirm: null, shown: 40, imp: null, restore: null, busy: '' };

const stamp = () => new Date().toISOString().slice(0, 10);
const zoneLabel = (id) => ZONES.find((z) => z.id === id)?.label || id;

// ---------- entry list ----------

function entryCard(state, e, gearById) {
  const units = state.settings.units;
  const when = e.start == null ? 'No date' : fmtDay(e.start);
  const detail = [e.start != null && !e.timeGuessed ? fmtTime(e.start) : null, fmtDuration(e.durationMin), e.effort === -1 ? 'easy' : e.effort === 1 ? 'hard' : null].filter(Boolean).join(' · ');
  const zoneBadges = Object.entries(e.comfort.zones || {})
    .filter(([, v]) => v != null && v !== e.comfort.overall)
    .map(([z, v]) => comfortBadge(v, `${zoneLabel(z)}: `));
  return h(
    'li',
    { class: 'entry' },
    h('div', { class: 'entry-head' }, h('strong', null, when), detail ? h('span', { class: 'muted' }, detail) : null, h('span', { class: 'tag' }, activityName(state, e.activity))),
    h('div', null, weatherLine(e.weather, units)),
    h('div', { class: 'entry-gear' }, outfitText(e.gear, gearById)),
    h('div', { class: 'badges' }, comfortBadge(e.comfort.overall), zoneBadges),
    e.notes ? h('div', { class: 'notes' }, `“${e.notes}”`) : null,
    h(
      'div',
      { class: 'row links' },
      h('button', { type: 'button', class: 'link', onClick: () => app.go('log', { entryId: e.id }) }, 'Edit'),
      ui.confirm === e.id
        ? [
            h(
              'button',
              {
                type: 'button',
                class: 'link danger',
                onClick: () => {
                  const copy = structuredClone(e);
                  ui.confirm = null;
                  store.commit((s) => { s.entries = s.entries.filter((x) => x.id !== e.id); });
                  toast('Outing deleted.', { action: 'Undo', onAction: () => store.commit((s) => { s.entries.push(copy); }) });
                },
              },
              'Really delete',
            ),
            h('button', { type: 'button', class: 'link', onClick: () => { ui.confirm = null; app.rerender(); } }, 'Keep'),
          ]
        : h('button', { type: 'button', class: 'link', onClick: () => { ui.confirm = e.id; app.rerender(); } }, 'Delete'),
    ),
  );
}

// ---------- weather gaps ----------

const hasGap = (e) => { const g = entryGaps(e); return g.acclim || g.weather; };

async function fillGaps() {
  const state = store.state;
  const loc = state.settings.location;
  const need = state.entries.filter(hasGap);
  if (!loc || !need.length || ui.busy) return;
  ui.busy = 'Looking up past weather…';
  app.rerender();
  try {
    // recent outings are in the forecast feed; older ones come from the archive, one request per year
    const recentFrom = Date.now() - (PAST_DAYS - 16) * DAY;
    const jobs = [];
    if (need.some((e) => e.start >= recentFrom)) jobs.push(loadForecast(loc));
    const years = new Map();
    for (const e of need.filter((x) => x.start < recentFrom)) {
      const y = new Date(e.start).getFullYear();
      const span = years.get(y) || { from: Infinity, to: -Infinity };
      span.from = Math.min(span.from, e.start - 15 * DAY);
      span.to = Math.max(span.to, Math.min(e.start + DAY, Date.now() - 6 * DAY));
      years.set(y, span);
    }
    for (const span of years.values()) if (span.to > span.from) jobs.push(loadArchive(loc, span.from, span.to));
    const seriesList = await Promise.all(jobs);
    let changed = 0;
    store.commit((s) => {
      for (const e of s.entries) {
        if (!hasGap(e)) continue;
        let did = false;
        for (const series of seriesList) did = fillEntryFromSeries(e, series) || did;
        if (did) changed++;
      }
    }, { silent: true });
    toast(changed ? `Filled in weather for ${changed} ${changed === 1 ? 'outing' : 'outings'}.` : 'Nothing could be filled in (the archive runs about a week behind).');
  } catch (err) {
    toast(err.message);
  }
  ui.busy = '';
  app.rerender();
}

// ---------- spreadsheet import ----------

function startImport() {
  ui.imp = { text: '', table: null, mapping: null, tempUnit: store.state.settings.units.temp, windUnit: store.state.settings.units.wind, defaultActivity: store.state.settings.lastActivity, error: '' };
  ui.restore = null;
  app.rerender();
}

function readTable() {
  const imp = ui.imp;
  const table = parseTable(imp.text);
  if (!table.rows.length) {
    imp.error = 'That does not look like a table with a header row and at least one more row.';
    imp.table = null;
  } else {
    imp.error = '';
    imp.table = table;
    imp.mapping = guessMapping(table.header, store.state.gear);
  }
  app.rerender();
}

const convert = (imp) =>
  convertRows(imp.table, imp.mapping, {
    tempUnit: imp.tempUnit,
    windUnit: imp.windUnit,
    defaultActivity: imp.defaultActivity,
    activities: store.state.activities,
    gear: store.state.gear,
    newId,
  });

function doImport() {
  const result = convert(ui.imp);
  const now = Date.now();
  store.commit((s) => {
    s.activities.push(...result.newActivities.map((a) => ({ ...a, created: now })));
    s.gear.push(...result.newGear);
    for (const e of result.entries) s.entries.push({ ...e, createdAt: now, updatedAt: now });
  }, { silent: true });
  requestPersistence();
  ui.imp = null;
  const n = result.entries.length;
  toast(`Imported ${n} ${n === 1 ? 'outing' : 'outings'}.${result.newGear.length ? ' Check the new gear on the Gear tab.' : ''}`);
  app.rerender();
}

function importPanel(state) {
  const imp = ui.imp;
  const body = [
    h('h2', { class: 'card-title' }, 'Import from a spreadsheet'),
    h('p', { class: 'muted small' }, 'In Google Sheets, select the cells including the header row, copy, and paste here. A .csv file works too. One row per outing; columns can be in any order.'),
    h('textarea', { rows: imp.table ? '3' : '7', class: 'mono', placeholder: 'Date\tActivity\tTemp\tWeather\tWhat I wore\tComfort', 'aria-label': 'Spreadsheet cells', value: imp.text, onInput: (e) => { imp.text = e.target.value; } }),
    h(
      'div',
      { class: 'row' },
      h('button', { type: 'button', class: 'btn', onClick: readTable }, imp.table ? 'Read again' : 'Read it'),
      h('label', { class: 'btn ghost file' }, 'Choose a .csv file', h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv,text/plain', onChange: async (e) => { const f = e.target.files[0]; if (f) { imp.text = await f.text(); readTable(); } } })),
      h('button', { type: 'button', class: 'btn ghost', onClick: () => { ui.imp = null; app.rerender(); } }, 'Cancel'),
    ),
    imp.error ? h('p', { class: 'error' }, imp.error) : null,
  ];

  if (imp.table) {
    const { header, rows } = imp.table;
    const sample = (i) => rows.map((r) => r[i]).find((c) => c) || '';
    const gearOptions = state.gear.map((g) => ({ id: g.id, label: g.name }));
    body.push(
      h('h3', { class: 'sub' }, 'What each column is'),
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'map' },
          h('thead', null, h('tr', null, h('th', null, 'Column'), h('th', null, 'Example'), h('th', null, 'Use as'))),
          h(
            'tbody',
            null,
            header.map((title, i) =>
              h(
                'tr',
                null,
                h('th', { scope: 'row' }, title),
                h('td', { class: 'muted' }, sample(i).slice(0, 40)),
                h(
                  'td',
                  null,
                  select(FIELDS, imp.mapping[i].field, (v) => { imp.mapping[i] = { field: v, gearId: v === 'gearflag' ? imp.mapping[i].gearId || gearOptions[0]?.id : null }; app.rerender(); }, { 'aria-label': `Use column ${title} as` }),
                  imp.mapping[i].field === 'gearflag' ? select(gearOptions, imp.mapping[i].gearId, (v) => { imp.mapping[i].gearId = v; app.rerender(); }, { 'aria-label': `Gear item for column ${title}` }) : null,
                ),
              ),
            ),
          ),
        ),
      ),
    );
    const mapped = new Set(imp.mapping.map((m) => m.field));
    body.push(
      h(
        'div',
        { class: 'grid2' },
        field('Temperatures are in', select([{ id: 'F', label: '°F' }, { id: 'C', label: '°C' }], imp.tempUnit, (v) => { imp.tempUnit = v; app.rerender(); })),
        field('Wind is in', select([{ id: 'mph', label: 'mph' }, { id: 'kmh', label: 'km/h' }], imp.windUnit, (v) => { imp.windUnit = v; app.rerender(); })),
        mapped.has('activity') ? null : field('Activity for every row', select(state.activities.map((a) => ({ id: a.id, label: a.name })), imp.defaultActivity, (v) => { imp.defaultActivity = v; app.rerender(); })),
      ),
    );

    const result = convert(imp);
    const tempGear = new Map([...state.gear, ...result.newGear].map((g) => [g.id, g]));
    const tempState = { ...state, activities: [...state.activities, ...result.newActivities] };
    const n = result.entries.length;
    body.push(
      h('h3', { class: 'sub' }, `Preview: ${n} ${n === 1 ? 'outing' : 'outings'}${result.skipped ? `, ${result.skipped} ${result.skipped === 1 ? 'row' : 'rows'} skipped` : ''}`),
      h(
        'ul',
        { class: 'entries preview' },
        result.entries.slice(0, 4).map((e) =>
          h(
            'li',
            { class: 'entry' },
            h('div', { class: 'entry-head' }, h('strong', null, e.start == null ? 'No date' : fmtDay(e.start)), h('span', { class: 'tag' }, activityName(tempState, e.activity))),
            h('div', null, weatherLine(e.weather, state.settings.units)),
            h('div', { class: 'entry-gear' }, outfitText(e.gear, tempGear)),
            h('div', { class: 'badges' }, comfortBadge(e.comfort.overall), Object.entries(e.comfort.zones).map(([z, v]) => comfortBadge(v, `${zoneLabel(z)}: `))),
          ),
        ),
      ),
      n > 4 ? h('p', { class: 'muted small' }, `…and ${n - 4} more.`) : null,
      result.newActivities.length ? h('p', { class: 'note' }, `New activities: ${result.newActivities.map((a) => a.name).join(', ')}.`) : null,
      result.newGear.length
        ? h('p', { class: 'note' }, `Gear not recognised. It will be added as new items with warmth 1, and not recommended until you have checked them on the Gear tab: ${result.newGear.map((g) => `${g.name} (${SLOT_BY_ID[g.slot].label.toLowerCase()})`).join(', ')}.`)
        : null,
      result.warnings.length
        ? h('details', { class: 'warnings' }, h('summary', null, `${result.warnings.length} ${result.warnings.length === 1 ? 'note' : 'notes'} about rows`), h('ul', null, result.warnings.slice(0, 30).map((w) => h('li', null, w))))
        : null,
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary', disabled: n === 0, onClick: doImport }, `Import ${n} ${n === 1 ? 'outing' : 'outings'}`)),
    );
  }
  return h('section', { class: 'card' }, body);
}

// ---------- backup ----------

function restorePanel() {
  const r = ui.restore;
  return h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, 'Restore a backup'),
    r.data
      ? [
          h('p', null, `This backup holds ${r.data.entries.length} ${r.data.entries.length === 1 ? 'outing' : 'outings'}.`),
          h(
            'div',
            { class: 'row' },
            h('button', { type: 'button', class: 'btn primary', onClick: () => { let added = 0; store.commit((s) => { added = mergeBackup(s, r.data); }, { silent: true }); ui.restore = null; toast(`Merged: ${added} new ${added === 1 ? 'outing' : 'outings'}.`); app.rerender(); } }, 'Merge with what is here'),
            h('button', { type: 'button', class: 'btn danger', onClick: () => { const data = r.data; ui.restore = null; store.replace(data); toast('Replaced everything with the backup.'); } }, 'Replace everything'),
            h('button', { type: 'button', class: 'btn ghost', onClick: () => { ui.restore = null; app.rerender(); } }, 'Cancel'),
          ),
        ]
      : [
          h('p', { class: 'muted small' }, 'Choose a backup file made with "Backup" on this page.'),
          h(
            'div',
            { class: 'row' },
            h(
              'label',
              { class: 'btn file' },
              'Choose backup file',
              h('input', {
                type: 'file',
                accept: '.json,application/json',
                onChange: async (e) => {
                  const f = e.target.files[0];
                  if (!f) return;
                  try {
                    const data = JSON.parse(await f.text());
                    if (!Array.isArray(data?.entries)) throw new Error('not a backup');
                    r.data = data;
                    r.error = '';
                  } catch {
                    r.error = 'That file is not a Gear Predictor backup.';
                  }
                  app.rerender();
                },
              }),
            ),
            h('button', { type: 'button', class: 'btn ghost', onClick: () => { ui.restore = null; app.rerender(); } }, 'Cancel'),
          ),
          r.error ? h('p', { class: 'error' }, r.error) : null,
        ],
  );
}

// ---------- page ----------

export function render(root) {
  const state = store.state;
  const gearById = gearMap(state);
  const all = [...state.entries].sort((a, b) => (b.start ?? -Infinity) - (a.start ?? -Infinity));
  if (ui.filter !== 'all' && !state.activities.some((a) => a.id === ui.filter)) ui.filter = 'all';
  const list = ui.filter === 'all' ? all : all.filter((e) => e.activity === ui.filter);
  const counts = new Map();
  for (const e of all) counts.set(e.activity, (counts.get(e.activity) || 0) + 1);
  const gaps = all.filter(hasGap).length;

  put(root, h('h1', { class: 'page-title' }, 'History'));

  if (ui.imp) put(root, importPanel(state));
  else if (ui.restore) put(root, restorePanel());
  else {
    put(
      root,
      h(
        'div',
        { class: 'row tools' },
        h('button', { type: 'button', class: 'btn', onClick: startImport }, 'Import spreadsheet'),
        all.length ? h('button', { type: 'button', class: 'btn ghost', onClick: () => download(`gear-log-${stamp()}.csv`, entriesToCsv(state), 'text/csv') }, 'Export CSV') : null,
        all.length ? h('button', { type: 'button', class: 'btn ghost', onClick: () => download(`gear-predictor-backup-${stamp()}.json`, JSON.stringify(state, null, 1), 'application/json') }, 'Backup') : null,
        h('button', { type: 'button', class: 'btn ghost', onClick: () => { ui.restore = { data: null, error: '' }; app.rerender(); } }, 'Restore'),
      ),
    );
  }

  if (!all.length) {
    if (!ui.imp && !ui.restore) {
      put(
        root,
        h(
          'section',
          { class: 'card empty-state' },
          h('h2', { class: 'card-title' }, 'Nothing logged yet'),
          h('p', null, 'After a run or ride, log what you wore and how it felt. A handful of outings is enough for the recommendations to start following you rather than the general guideline.'),
          h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary', onClick: () => app.go('log', {}) }, 'Log an outing')),
        ),
      );
    }
    return;
  }

  if (gaps && state.settings.location && !ui.imp && !ui.restore) {
    put(
      root,
      h(
        'section',
        { class: 'card banner' },
        h('p', null, `${gaps} ${gaps === 1 ? 'outing is' : 'outings are'} missing weather that can be looked up for ${state.settings.location.name}: the two-week average before the outing (how acclimated you were) and, where the time of day is known, wind and sky. What you recorded is kept.`),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', disabled: !!ui.busy, onClick: fillGaps }, ui.busy || 'Fill in from the weather archive')),
      ),
    );
  }

  put(
    root,
    chips({
      label: 'Show',
      small: true,
      options: [{ id: 'all', label: `All (${all.length})` }, ...state.activities.filter((a) => counts.get(a.id)).map((a) => ({ id: a.id, label: `${a.name} (${counts.get(a.id)})` }))],
      value: ui.filter,
      onPick: (id) => { ui.filter = id; ui.shown = 40; app.rerender(); },
    }),
    h('ul', { class: 'entries' }, list.slice(0, ui.shown).map((e) => entryCard(state, e, gearById))),
    list.length > ui.shown ? h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn ghost', onClick: () => { ui.shown += 40; app.rerender(); } }, `Show more (${list.length - ui.shown} left)`)) : null,
  );
}
