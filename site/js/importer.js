// Spreadsheet in, spreadsheet out. Pure functions, no DOM.
//
// Import is forgiving on purpose: the source is somebody's hand-kept sheet,
// pasted straight from Google Sheets (tab-separated) or saved as CSV. Columns
// are matched to fields by their header, free text like "LS jersey, vest,
// knee warmers" is matched against the gear list, and "hands were cold" becomes
// a rating for the hands.

import { COMFORT_LEVELS, ZONES } from './defaults.js';

export const FIELDS = [
  { id: 'ignore', label: '(ignore)' },
  { id: 'date', label: 'Date (may include time)' },
  { id: 'time', label: 'Time of day' },
  { id: 'activity', label: 'Activity' },
  { id: 'temp', label: 'Temperature' },
  { id: 'feels', label: 'Feels-like temperature' },
  { id: 'wind', label: 'Wind' },
  { id: 'gust', label: 'Wind gusts' },
  { id: 'humidity', label: 'Humidity %' },
  { id: 'cloud', label: 'Cloud cover %' },
  { id: 'sky', label: 'Sky (sunny / cloudy)' },
  { id: 'rain', label: 'Rain' },
  { id: 'conditions', label: 'Weather as text' },
  { id: 'gear', label: 'What I wore (list)' },
  { id: 'gearflag', label: 'One gear item (yes / no)' },
  { id: 'comfort', label: 'How it felt' },
  { id: 'effort', label: 'Effort' },
  { id: 'duration', label: 'Duration' },
  { id: 'acclim', label: 'Acclimation temperature' },
  { id: 'notes', label: 'Notes' },
];

// ---------- reading a table ----------

export function parseTable(text) {
  const src = String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const firstLine = src.split('\n', 1)[0] || '';
  const delim = src.includes('\t') ? '\t' : firstLine.split(';').length > firstLine.split(',').length ? ';' : ',';
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  rows.push(row);
  const clean = rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
  if (!clean.length) return { header: [], rows: [] };
  const width = Math.max(...clean.map((r) => r.length));
  const pad = (r) => Array.from({ length: width }, (_, i) => r[i] ?? '');
  const header = pad(clean[0]).map((c, i) => c || `Column ${i + 1}`);
  return { header, rows: clean.slice(1).map(pad) };
}

// ---------- matching names ----------

const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[¾]/g, '3/4')
    .replace(/[^a-z0-9/]+/g, ' ')
    .trim();
const singular = (s) => s.replace(/\b(\w{3,})s\b/g, '$1');
const key = (s) => singular(norm(s));

function gearNames(item) {
  const names = [item.name, ...(item.aliases || [])];
  // "Headband / ear cover" also answers to each half
  for (const part of item.name.split('/')) names.push(part);
  return [...new Set(names.map(key).filter(Boolean))];
}

export function matchGear(token, gear) {
  const k = key(token);
  if (!k) return null;
  let best = null;
  for (const item of gear) {
    for (const name of gearNames(item)) {
      let score = 0;
      if (name === k) score = 1000 + name.length;
      else if (name.length >= 3 && new RegExp(`\\b${name.replace(/[/]/g, '\\/')}\\b`).test(k)) score = name.length;
      if (score && (!best || score > best.score)) best = { item, score };
    }
  }
  return best ? best.item : null;
}

const SLOT_WORDS = [
  ['shoecover', /bootie|shoe cover|overshoe|toe cover|toe warmer/],
  ['socks', /sock|insole|foot warmer|feet warmer/],
  ['gloves', /glove|mitt/],
  ['neck', /buff|gaiter|neck|scarf/],
  ['head', /cap|hat|beanie|headband|balaclava|ear|hood\b/],
  ['arms', /arm/],
  ['legwarm', /leg warmer|knee warmer|legwarmer|kneewarmer/],
  ['bottoms', /tight|short|pant|bib|knicker|legging|capri|trouser|jean/],
  ['base', /base ?layer|undershirt|base/],
  ['outer', /jacket|vest|gilet|shell|hoodie|fleece|sweater|coat|windbreaker/],
  ['top', /jersey|shirt|tee|sleeve|top|singlet|tank/],
];

export function guessSlot(name) {
  const k = norm(name);
  for (const [slot, re] of SLOT_WORDS) if (re.test(k)) return slot;
  return 'outer';
}

// Only words that settle it. "Gravel ride" is none of these and becomes its own
// activity; a bare "ride" or "bike" is taken as road biking.
const ACTIVITY_WORDS = [
  ['mtb', /\bmtb\b|mountain/],
  ['longboard', /longboard|skate/],
  ['road', /\broad|^(bike|biking|bike ride|cycling|cycle|ride|riding)$/],
  ['run', /\b(run|running|jog|jogging)\b/],
];

export function matchActivity(text, activities) {
  const k = norm(text);
  if (!k) return null;
  const exact = activities.find((a) => norm(a.name) === k || a.id === k);
  if (exact) return exact;
  for (const [id, re] of ACTIVITY_WORDS) {
    if (re.test(k)) {
      const found = activities.find((a) => a.id === id);
      if (found) return found;
    }
  }
  return activities.find((a) => norm(a.name).includes(k) || k.includes(norm(a.name))) || null;
}

function guessProfile(name) {
  const k = norm(name);
  if (/run|jog|hik|walk|ski/.test(k)) return 'run';
  if (/mtb|mountain|trail|gravel/.test(k)) return 'mtb';
  if (/road|cycl|bike|ride/.test(k)) return 'road';
  return 'board';
}

// ---------- reading cells ----------

export function parseNumber(text) {
  const m = String(text ?? '').replace(/−/g, '-').match(/-?\d+(?:[.,]\d+)?/);
  return m ? Number(m[0].replace(',', '.')) : null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function parseTimeOfDay(text) {
  const m = String(text || '').match(/(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?/i);
  if (!m || (m[2] == null && !m[3])) return null;
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  const half = (m[3] || '').toLowerCase()[0];
  if (half === 'p' && h < 12) h += 12;
  if (half === 'a' && h === 12) h = 0;
  return h < 24 && min < 60 ? { h, min } : null;
}

// Returns { ms, hasTime } or null. `order` is 'MDY' or 'DMY' for 3/4/2026.
export function parseDate(text, timeText, order = 'MDY', now = new Date()) {
  const s = String(text || '').trim().replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*[,.]?\s+/i, '');
  if (!s) return null;
  let y;
  let mo;
  let d;
  let rest = '';
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/))) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    rest = m[4];
  } else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?(.*)$/))) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    [mo, d] = order === 'DMY' || a > 12 ? [b, a] : [a, b];
    y = m[3] ? Number(m[3]) : null;
    if (y != null && y < 100) y += 2000;
    rest = m[4];
  } else if ((m = s.match(/([a-z]{3,9})\.?\s+(\d{1,2})(?!\d)(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?(.*)$/i)) && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) {
    [mo, d, y] = [MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, Number(m[2]), m[3] ? Number(m[3]) : null];
    rest = m[4];
  } else if ((m = s.match(/(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?(?:,?\s*(\d{4}))?(.*)$/i)) && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) {
    [d, mo, y] = [Number(m[1]), MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, m[3] ? Number(m[3]) : null];
    rest = m[4];
  } else return null;
  if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
  const time = parseTimeOfDay(timeText) || parseTimeOfDay(rest.replace(/^[\sT,]+/, ''));
  const build = (year) => new Date(year, mo - 1, d, time ? time.h : 12, time ? time.min : 0);
  let date;
  if (y == null) {
    // no year written: the most recent such day that is not in the future
    date = build(now.getFullYear());
    if (date.getTime() > now.getTime() + 24 * 3600e3) date = build(now.getFullYear() - 1);
  } else date = build(y);
  return Number.isFinite(date.getTime()) ? { ms: date.getTime(), hasTime: !!time } : null;
}

const WIND_WORDS = [
  [/very windy|gusty|gale|howling|strong/, 22],
  [/windy|blustery|stiff/, 15],
  [/breez|light|moderate|some wind/, 8],
  [/calm|still|no wind|none/, 2],
];
const SKY_WORDS = [
  [/night|dark|pre ?dawn|after sunset/, { isDay: 0 }],
  [/partly|partial|mixed|some sun|scattered|hazy/, { cloud: 50, isDay: 1 }],
  [/overcast|cloudy|clouds|grey|gray|fog|gloomy/, { cloud: 90, isDay: 1 }],
  [/sunny|sun|clear|bright/, { cloud: 10, isDay: 1 }],
];
const RAIN_WORDS = [
  [/no rain|dry/, 0],
  [/drizzle|mist|damp|sprinkle|light rain|wet road/, 0.4],
  [/rain|shower|pour|wet|snow|sleet/, 1],
];

const firstWord = (text, table) => {
  const k = norm(text);
  for (const [re, value] of table) if (re.test(k)) return value;
  return undefined;
};

export function parseWind(text, unit = 'mph') {
  const n = parseNumber(text);
  if (n != null) return /km|kph/i.test(text) || (unit === 'kmh' && !/mph/i.test(text)) ? n / 1.609344 : n;
  return firstWord(text, WIND_WORDS) ?? null;
}
export const parseSky = (text) => firstWord(text, SKY_WORDS) ?? null;
export function parseRain(text) {
  const k = norm(text);
  if (!k) return null;
  if (/^(y|yes|true|x)$/.test(k)) return 1;
  if (/^(n|no|false|0)$/.test(k)) return 0;
  return firstWord(text, RAIN_WORDS) ?? null;
}

export function parseTemp(text, unit = 'F') {
  const n = parseNumber(text);
  if (n == null) return null;
  const marked = String(text).match(/°?\s*([cf])\b/i);
  const u = marked ? marked[1].toUpperCase() : unit;
  return u === 'C' ? (n * 9) / 5 + 32 : n;
}

// "55F, sunny, light wind" → temperature, sky, wind, rain
export function parseConditions(text, tempUnit = 'F') {
  const out = {};
  const s = String(text || '');
  const wind = s.match(/(\d+(?:\.\d+)?)\s*(mph|km\/?h|kph)/i);
  if (wind) out.windMph = /mph/i.test(wind[2]) ? Number(wind[1]) : Number(wind[1]) / 1.609344;
  else {
    const w = firstWord(s, WIND_WORDS);
    if (w != null && /wind|breez|calm|gust|still/i.test(s)) out.windMph = w;
  }
  const temp = s.replace(wind ? wind[0] : '', '').match(/(-?\d+(?:\.\d+)?)\s*(?:°|deg|degrees)?\s*([cf])?\b/i);
  if (temp) out.tempF = (temp[2] || tempUnit).toUpperCase() === 'C' ? (Number(temp[1]) * 9) / 5 + 32 : Number(temp[1]);
  const sky = parseSky(s);
  if (sky) Object.assign(out, sky);
  const rain = firstWord(s, RAIN_WORDS);
  if (rain != null) out.wet = rain;
  return out;
}

// whole words only: "warm" must not count as "arm", nor "early" as "ear"
const ZONE_WORDS = [
  ['hands', /\b(hands?|fingers?|thumbs?)\b/],
  ['feet', /\b(feet|foot|toes?)\b/],
  ['head', /\b(head|ears?|face|neck|nose)\b/],
  ['legs', /\b(legs?|knees?|thighs?|quads?)\b/],
  ['upper', /\b(arms?|core|chest|torso|shoulders?|upper)\b/],
];

function comfortOfClause(k) {
  if (/warm enough|comfortably warm|nice and warm|stayed warm|kept warm|not (too |that )?(cold|warm|hot)|not over ?dressed/.test(k)) return 0;
  if (/(a bit|slightly|a little|little|somewhat|kind of|kinda|bit) too (cold|cool)/.test(k)) return -1;
  if (/(a bit|slightly|a little|little|somewhat|kind of|kinda|bit) too (hot|warm)/.test(k)) return 1;
  if (/freez|frozen|froze|too cold|very cold|numb|bitter|miserabl/.test(k)) return -2;
  if (/too hot|too warm|very hot|very warm|overheat|boiling|swelter|roasting|drenched/.test(k)) return 2;
  if (/cold|chilly|cool|chill|under ?dressed|needed more|wanted more|could have used/.test(k)) return -1;
  if (/warm|hot|sweaty|sweat|over ?dressed/.test(k)) return 1;
  if (/perfect|just right|good|great|comfortable|comfy|fine|ok|okay|ideal|spot on|nailed/.test(k)) return 0;
  return null;
}

// scale: 'five' (1 = too cold … 5 = too hot) or 'signed' (−2 … +2), for bare numbers
export function parseComfort(text, scale = 'five') {
  const s = String(text || '').trim();
  const out = { overall: null, zones: {} };
  if (!s) return out;
  if (/^[-−+]?\d+(\.\d+)?$/.test(s)) {
    const n = parseNumber(s);
    const v = scale === 'signed' ? n : n - 3;
    out.overall = Math.max(-2, Math.min(2, Math.round(v)));
    return out;
  }
  const exact = COMFORT_LEVELS.find((l) => l.label.toLowerCase() === s.toLowerCase());
  if (exact) return { overall: exact.value, zones: {} };
  const clauses = s
    .toLowerCase()
    .split(/[,;.\n]| but | though | except /)
    // "hands cold and feet fine" is two statements, "ears and fingers cold" is one
    .flatMap((clause) => {
      const parts = clause.split(' and ');
      return parts.every((part) => comfortOfClause(norm(part)) != null) ? parts : [clause];
    });
  for (const clause of clauses) {
    const k = norm(clause);
    if (!k) continue;
    const value = comfortOfClause(k);
    if (value == null) continue;
    const zones = ZONE_WORDS.filter(([, re]) => re.test(k)).map(([id]) => id);
    if (zones.length) for (const z of zones) out.zones[z] = value;
    else if (out.overall == null) out.overall = value;
  }
  // "hands were cold" alone implies the rest was fine
  if (out.overall == null && Object.keys(out.zones).length) out.overall = 0;
  return out;
}

function parseEffort(text) {
  const k = norm(text);
  if (!k) return 0;
  if (/easy|recovery|low|chill|social|slow/.test(k)) return -1;
  if (/hard|race|interval|tempo|high|fast|hammer/.test(k)) return 1;
  const n = parseNumber(k);
  if (n != null && n >= 1 && n <= 3) return Math.round(n) - 2;
  return 0;
}

function parseDuration(text, headerSaysHours) {
  const s = String(text || '').trim();
  if (!s) return null;
  const clock = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const n = parseNumber(s);
  if (n == null) return null;
  if (/h/i.test(s) || headerSaysHours) return Math.round(n * 60);
  return Math.round(n);
}

const truthy = (text) => /^(x|y|yes|true|1|✓|✔|✅)$/i.test(String(text || '').trim());

// ---------- columns ----------

export function guessMapping(header, gear = []) {
  const used = new Set();
  const once = (field) => {
    if (used.has(field)) return null;
    used.add(field);
    return field;
  };
  return header.map((title) => {
    const k = norm(title);
    const pick = (field) => ({ field, gearId: null });
    if (/note|comment|remark/.test(k)) return pick('notes');
    if (/acclim/.test(k)) return pick('acclim');
    if (/feels like|apparent|wind ?chill|real ?feel/.test(k)) return pick('feels');
    if (/gust/.test(k)) return pick('gust');
    if (/humid/.test(k)) return pick('humidity');
    if (/comfort|felt|feel|how was|rating|verdict/.test(k)) return pick('comfort');
    if (/gear|wore|wear|worn|cloth|outfit|kit|layer/.test(k)) return pick('gear');
    if (/activity|sport|workout/.test(k)) return pick(once('activity') || 'ignore');
    if (/temp|deg|°/.test(k)) return pick(once('temp') || 'ignore');
    if (/wind/.test(k)) return pick('wind');
    if (/cloud ?cover|cloud %|clouds? pct/.test(k) || k === 'cloud') return pick('cloud');
    if (/sky|sun|cloud/.test(k)) return pick('sky');
    if (/rain|precip|wet/.test(k)) return pick('rain');
    if (/weather|condition/.test(k)) return pick('conditions');
    if (/effort|intensity/.test(k)) return pick('effort');
    if (/duration|length|minutes|mins|hours|how long/.test(k)) return pick('duration');
    if (/date|day|when/.test(k)) return pick(once('date') || 'ignore');
    if (/time|start/.test(k)) return pick(once('time') || 'ignore');
    if (/type|ride|run/.test(k)) return pick(once('activity') || 'ignore');
    const item = matchGear(title, gear);
    if (item) return { field: 'gearflag', gearId: item.id };
    return pick('ignore');
  });
}

const headerUnit = (title) => {
  const t = String(title).toLowerCase();
  if (/°\s*c|\(c\)|celsius/.test(t)) return { temp: 'C' };
  if (/°\s*f|\(f\)|fahrenheit/.test(t)) return { temp: 'F' };
  if (/km/.test(t)) return { wind: 'kmh' };
  if (/mph/.test(t)) return { wind: 'mph' };
  return {};
};

const titleCase = (s) => s.replace(/\s+/g, ' ').trim().replace(/^\w/, (c) => c.toUpperCase());

// Turn mapped rows into entries. Nothing is saved here; the caller gets the
// entries plus the gear and activities that had to be invented, to show first.
// options: { tempUnit, windUnit, dateOrder, defaultActivity, activities, gear, newId, now }
export function convertRows(table, mapping, options) {
  const { tempUnit = 'F', windUnit = 'mph', defaultActivity, newId, now = new Date() } = options;
  const activities = [...options.activities];
  const gear = [...options.gear];
  const newGear = [];
  const newActivities = [];
  const warnings = [];
  const entries = [];
  const cols = (field) => mapping.map((m, i) => (m.field === field ? i : -1)).filter((i) => i >= 0);
  const unitOf = (i, kind, fallback) => headerUnit(table.header[i])[kind] || fallback;

  // 3/4/2026: day first only if some first number cannot be a month
  let order = options.dateOrder;
  if (!order) {
    order = 'MDY';
    for (const i of cols('date')) {
      for (const row of table.rows) {
        const m = row[i].match(/^(\d{1,2})[/.-](\d{1,2})/);
        if (m && Number(m[1]) > 12) order = 'DMY';
      }
    }
  }
  // bare numbers in a comfort column: −2…2 if any is zero or negative, else 1…5
  const comfortNumbers = cols('comfort').flatMap((i) => table.rows.map((r) => r[i]).filter((c) => /^[-−+]?\d+(\.\d+)?$/.test(c)).map(parseNumber));
  const scale = comfortNumbers.some((n) => n <= 0) ? 'signed' : 'five';

  const gearFor = (token) => {
    let item = matchGear(token, gear);
    if (!item) {
      const slot = guessSlot(token);
      item = { id: newId(), name: titleCase(token), slot, warmth: 1, acts: null, review: true };
      gear.push(item);
      newGear.push(item);
    }
    return item;
  };

  table.rows.forEach((row, r) => {
    const cell = (field) => cols(field).map((i) => row[i]).filter(Boolean);
    const line = r + 2;
    const entry = {
      id: newId(),
      activity: null,
      start: null,
      durationMin: null,
      effort: 0,
      weather: { source: 'import' },
      acclimF: null,
      gear: [],
      comfort: { overall: null, zones: {} },
      notes: '',
      imported: true,
    };

    const dateText = cell('date')[0];
    if (dateText) {
      const parsed = parseDate(dateText, cell('time')[0], order, now);
      if (parsed) {
        entry.start = parsed.ms;
        if (!parsed.hasTime) entry.timeGuessed = true;
      } else warnings.push(`Row ${line}: could not read the date "${dateText}".`);
    }

    const actText = cell('activity')[0];
    if (actText) {
      let act = matchActivity(actText, activities);
      if (!act) {
        act = { id: newId(), name: titleCase(actText), profile: guessProfile(actText) };
        activities.push(act);
        newActivities.push(act);
      }
      entry.activity = act.id;
    } else entry.activity = defaultActivity;

    const w = entry.weather;
    for (const i of cols('conditions')) Object.assign(w, parseConditions(row[i], tempUnit));
    for (const i of cols('temp')) if (row[i]) w.tempF = parseTemp(row[i], unitOf(i, 'temp', tempUnit)) ?? w.tempF;
    for (const i of cols('feels')) if (row[i]) w.feelsF = parseTemp(row[i], unitOf(i, 'temp', tempUnit));
    for (const i of cols('acclim')) if (row[i]) entry.acclimF = parseTemp(row[i], unitOf(i, 'temp', tempUnit));
    for (const i of cols('wind')) if (row[i]) w.windMph = parseWind(row[i], unitOf(i, 'wind', windUnit)) ?? w.windMph;
    for (const i of cols('gust')) if (row[i]) w.gustMph = parseWind(row[i], unitOf(i, 'wind', windUnit));
    for (const i of cols('humidity')) if (row[i]) w.humidity = parseNumber(row[i]);
    for (const i of cols('cloud')) if (row[i]) w.cloud = parseNumber(row[i]);
    for (const i of cols('sky')) {
      const sky = parseSky(row[i]);
      if (sky) Object.assign(w, sky);
    }
    for (const i of cols('rain')) {
      const wet = parseRain(row[i]);
      if (wet != null) w.wet = wet;
    }

    const seen = new Set();
    const add = (item) => {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        entry.gear.push(item.id);
      }
    };
    for (const text of cell('gear')) {
      for (const token of text.split(/[,;+&\n]|\s+and\s+|\s+w\/\s+|\s+with\s+/i)) {
        const t = token.trim();
        if (t && !/^(none|nothing|n\/a|-)$/i.test(t)) add(gearFor(t));
      }
    }
    mapping.forEach((m, i) => {
      if (m.field !== 'gearflag' || !truthy(row[i])) return;
      const item = gear.find((g) => g.id === m.gearId);
      if (item) add(item);
    });

    const comfortText = cell('comfort').join('; ');
    if (comfortText) {
      entry.comfort = parseComfort(comfortText, scale);
      if (entry.comfort.overall == null) {
        entry.notes = comfortText;
        warnings.push(`Row ${line}: could not turn "${comfortText}" into a rating; kept it as a note.`);
      }
    }

    for (const i of cols('effort')) if (row[i]) entry.effort = parseEffort(row[i]);
    for (const i of cols('duration')) if (row[i]) entry.durationMin = parseDuration(row[i], /hour|hrs?\b|\(h\)/i.test(table.header[i]));
    const notes = cell('notes').join(' · ');
    if (notes) entry.notes = entry.notes ? `${entry.notes} · ${notes}` : notes;

    if (!entry.activity) {
      warnings.push(`Row ${line}: no activity; skipped.`);
      return;
    }
    if (w.tempF == null && !entry.gear.length && entry.comfort.overall == null) {
      warnings.push(`Row ${line}: no temperature, gear or rating; skipped.`);
      return;
    }
    entries.push(entry);
  });

  return { entries, newGear, newActivities, warnings, skipped: table.rows.length - entries.length };
}

// ---------- writing a table ----------

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const round1 = (v) => (v == null || !Number.isFinite(v) ? '' : Math.round(v * 10) / 10);

// Always °F and mph, said so in the headers, so the file reads back in unchanged.
export function entriesToCsv(state) {
  const gearName = new Map(state.gear.map((g) => [g.id, g.name]));
  const actName = new Map(state.activities.map((a) => [a.id, a.name]));
  const zoneLabel = new Map(ZONES.map((z) => [z.id, z.label]));
  const label = (v) => COMFORT_LEVELS.find((l) => l.value === v)?.label || '';
  const p = (n) => String(n).padStart(2, '0');
  const head = ['Date', 'Time', 'Activity', 'Duration (min)', 'Effort', 'Temp (°F)', 'Feels like (°F)', 'Wind (mph)', 'Gust (mph)', 'Humidity (%)', 'Cloud cover (%)', 'Sky', 'Rain', 'Acclimation (°F)', 'Gear', 'Comfort', 'Comfort by body part', 'Notes'];
  const lines = [head];
  const sorted = [...state.entries].sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  for (const e of sorted) {
    const d = e.start != null ? new Date(e.start) : null;
    const w = e.weather || {};
    lines.push([
      d ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` : '',
      d && !e.timeGuessed ? `${p(d.getHours())}:${p(d.getMinutes())}` : '',
      actName.get(e.activity) || e.activity,
      e.durationMin ?? '',
      e.effort === -1 ? 'Easy' : e.effort === 1 ? 'Hard' : 'Normal',
      round1(w.tempF),
      round1(w.feelsF),
      round1(w.windMph),
      round1(w.gustMph),
      round1(w.humidity),
      round1(w.cloud),
      w.isDay === 0 ? 'dark' : '',
      w.wet == null ? '' : w.wet >= 0.6 ? 'rain' : w.wet >= 0.2 ? 'drizzle' : 'dry',
      round1(e.acclimF),
      (e.gear || []).map((id) => gearName.get(id)).filter(Boolean).join('; '),
      label(e.comfort?.overall),
      Object.entries(e.comfort?.zones || {}).map(([z, v]) => `${zoneLabel.get(z) || z}: ${label(v)}`).join('; '),
      e.notes || '',
    ]);
  }
  return lines.map((l) => l.map(csvCell).join(',')).join('\n') + '\n';
}
