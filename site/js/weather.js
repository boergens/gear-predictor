// Weather from Open-Meteo (https://open-meteo.com, CC BY 4.0, no API key).
// One forecast request covers the past month and the coming week, which is
// enough for "what should I wear at 3 pm", for the weather of an outing logged
// afterwards, and for the trailing average used as the acclimation measure.
// Older dates come from the archive endpoint.

const HOURLY = [
  'temperature_2m',
  'relative_humidity_2m',
  'apparent_temperature',
  'precipitation',
  'cloud_cover',
  'wind_speed_10m',
  'wind_gusts_10m',
  'is_day',
];
const COMMON = 'temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timezone=auto&timeformat=unixtime';
const HOUR = 3600e3;
const DAY = 24 * HOUR;
export const PAST_DAYS = 31;
const ACCLIM_DAYS = 14;
const WET_FULL_IN_PER_H = 0.04; // about 1 mm/h counts as properly wet

const place = (loc) => `latitude=${loc.lat.toFixed(3)}&longitude=${loc.lon.toFixed(3)}`;
const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);

export function forecastUrl(loc) {
  const hourly = [...HOURLY, 'precipitation_probability'].join(',');
  return `https://api.open-meteo.com/v1/forecast?${place(loc)}&hourly=${hourly}&past_days=${PAST_DAYS}&forecast_days=7&${COMMON}`;
}

export function archiveUrl(loc, startMs, endMs) {
  return `https://archive-api.open-meteo.com/v1/archive?${place(loc)}&start_date=${isoDate(startMs)}&end_date=${isoDate(endMs)}&hourly=${HOURLY.join(',')}&${COMMON}`;
}

export function geocodeUrl(name) {
  return `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=6&language=en&format=json`;
}

// Open-Meteo's response as plain parallel arrays with millisecond times.
export function toSeries(json) {
  const h = json?.hourly;
  if (!h?.time?.length) throw new Error('The weather service sent no data.');
  return {
    t: h.time.map((s) => s * 1000),
    temp: h.temperature_2m,
    humidity: h.relative_humidity_2m,
    feels: h.apparent_temperature,
    precip: h.precipitation,
    pop: h.precipitation_probability || null,
    cloud: h.cloud_cover,
    wind: h.wind_speed_10m,
    gust: h.wind_gusts_10m,
    isDay: h.is_day,
  };
}

// Value of one variable at a time, linearly between the two hours around it.
function at(series, key, ms) {
  const { t } = series;
  const v = series[key];
  if (!v || ms < t[0] || ms > t[t.length - 1]) return null;
  const i = Math.min(t.length - 2, Math.floor((ms - t[0]) / HOUR));
  const a = v[i];
  const b = v[i + 1];
  if (a == null && b == null) return null;
  if (a == null) return b;
  if (b == null) return a;
  return a + ((b - a) * (ms - t[i])) / HOUR;
}

const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

// Average conditions over an outing. null when the series does not cover it.
export function conditionsFor(series, startMs, durationMin = 60) {
  const endMs = startMs + Math.max(10, durationMin) * 60e3;
  const steps = Math.max(2, Math.ceil((endMs - startMs) / (30 * 60e3)) + 1);
  const times = Array.from({ length: steps }, (_, i) => startMs + ((endMs - startMs) * i) / (steps - 1));
  const sample = (key) => times.map((ms) => at(series, key, ms)).filter((x) => x != null);
  const temps = sample('temp');
  if (temps.length < steps) return null;
  const precip = mean(sample('precip')) ?? 0;
  const pops = sample('pop');
  const gusts = sample('gust');
  const day = mean(sample('isDay'));
  return {
    tempF: mean(temps),
    tempStartF: temps[0],
    tempEndF: temps[temps.length - 1],
    feelsF: mean(sample('feels')),
    humidity: mean(sample('humidity')),
    windMph: mean(sample('wind')),
    gustMph: gusts.length ? Math.max(...gusts) : null,
    cloud: mean(sample('cloud')),
    precipIn: precip,
    pop: pops.length ? Math.max(...pops) : null,
    isDay: day == null ? null : day >= 0.5 ? 1 : 0,
    wet: Math.min(1, Math.max(0, precip / WET_FULL_IN_PER_H)),
  };
}

// What the body is used to: the mean temperature of the two weeks before `ms`.
// null unless the series covers at least ten of those days.
export function acclimationFor(series, ms, days = ACCLIM_DAYS) {
  const from = ms - days * DAY;
  const vals = [];
  for (let i = 0; i < series.t.length; i++) {
    if (series.t[i] >= from && series.t[i] < ms && series.temp[i] != null) vals.push(series.temp[i]);
  }
  return vals.length >= 10 * 24 ? mean(vals) : null;
}

// ---------- network ----------

async function getJson(url) {
  let res;
  try {
    res = await fetch(url);
  } catch {
    throw new Error('Could not reach the weather service. Check the connection.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || body.error) throw new Error(body?.reason || `The weather service answered ${res.status}.`);
  return body;
}

const memory = new Map();
const FRESH_MS = 15 * 60e3;

export async function loadForecast(loc) {
  const key = `f:${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}`;
  const hit = memory.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.promise;
  const promise = getJson(forecastUrl(loc)).then(toSeries);
  memory.set(key, { at: Date.now(), promise });
  promise.catch(() => memory.delete(key));
  return promise;
}

export async function loadArchive(loc, startMs, endMs) {
  const key = `a:${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}:${isoDate(startMs)}:${isoDate(endMs)}`;
  if (!memory.has(key)) {
    const promise = getJson(archiveUrl(loc, startMs, endMs)).then(toSeries);
    memory.set(key, { at: Date.now(), promise });
    promise.catch(() => memory.delete(key));
  }
  return memory.get(key).promise;
}

// A series that covers an outing at `startMs` plus the two weeks before it.
export async function loadSeriesFor(loc, startMs, durationMin = 60) {
  const needFrom = startMs - (ACCLIM_DAYS + 1) * DAY;
  if (needFrom >= Date.now() - (PAST_DAYS - 1) * DAY) return loadForecast(loc);
  return loadArchive(loc, needFrom, startMs + durationMin * 60e3 + DAY);
}

export async function searchPlaces(name) {
  const body = await getJson(geocodeUrl(name.trim()));
  return (body.results || []).map((r) => ({
    name: [r.name, r.admin1, r.country_code].filter(Boolean).join(', '),
    lat: r.latitude,
    lon: r.longitude,
  }));
}

export function locateMe() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This browser cannot share a location.'));
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ name: 'My location', lat: pos.coords.latitude, lon: pos.coords.longitude }),
      (err) => reject(new Error(err.code === 1 ? 'Location permission was declined.' : 'Could not get a location.')),
      { maximumAge: 10 * 60e3, timeout: 15e3 },
    );
  });
}

// What can still be looked up for a logged entry. The acclimation average is a
// two-week mean, so the day is enough. The weather of the outing itself needs
// the real time of day: an imported row with only a date is left alone.
export function entryGaps(entry) {
  if (entry.start == null) return { acclim: false, weather: false };
  const w = entry.weather || {};
  return {
    acclim: entry.acclimF == null,
    weather: !entry.timeGuessed && (w.tempF == null || w.windMph == null || w.cloud == null),
  };
}

// Fill those gaps from a series. Values the user typed are never overwritten,
// and a typed temperature is not paired with a looked-up "feels like".
export function fillEntryFromSeries(entry, series) {
  let changed = false;
  const gaps = entryGaps(entry);
  const cond = gaps.weather ? conditionsFor(series, entry.start, entry.durationMin || 60) : null;
  if (cond) {
    const w = (entry.weather ||= {});
    const typedTemp = w.tempF != null;
    for (const key of ['tempF', 'feelsF', 'humidity', 'windMph', 'gustMph', 'cloud', 'isDay', 'wet']) {
      if (key === 'feelsF' && typedTemp) continue;
      if (w[key] == null && cond[key] != null) {
        w[key] = key === 'isDay' ? cond[key] : Math.round(cond[key] * 10) / 10;
        changed = true;
      }
    }
  }
  if (gaps.acclim) {
    const acc = acclimationFor(series, entry.start);
    if (acc != null) {
      entry.acclimF = Math.round(acc * 10) / 10;
      changed = true;
    }
  }
  return changed;
}
