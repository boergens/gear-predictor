import test from 'node:test';
import assert from 'node:assert/strict';
import { toSeries, conditionsFor, acclimationFor, forecastUrl, archiveUrl, fillEntryFromSeries, entryGaps } from '../site/js/weather.js';

const HOUR = 3600e3;
const T0 = Date.UTC(2026, 10, 1, 0);

// 30 days of hourly data in the shape Open-Meteo returns
function fakeResponse(hours = 30 * 24) {
  const idx = Array.from({ length: hours }, (_, i) => i);
  return {
    hourly: {
      time: idx.map((i) => (T0 + i * HOUR) / 1000),
      temperature_2m: idx.map((i) => 40 + (i % 24)), // 40 at midnight UTC, +1 per hour
      relative_humidity_2m: idx.map(() => 60),
      apparent_temperature: idx.map((i) => 36 + (i % 24)),
      precipitation: idx.map((i) => (i === 20 * 24 + 15 ? 0.08 : 0)),
      precipitation_probability: idx.map((i) => (i >= 20 * 24 + 14 && i <= 20 * 24 + 16 ? 80 : 5)),
      cloud_cover: idx.map(() => 25),
      wind_speed_10m: idx.map(() => 10),
      wind_gusts_10m: idx.map((i) => (i === 20 * 24 + 11 ? 30 : 15)),
      is_day: idx.map((i) => (i % 24 >= 12 && i % 24 < 22 ? 1 : 0)),
    },
  };
}

test('toSeries: seconds become milliseconds, empty answers are refused', () => {
  const s = toSeries(fakeResponse(48));
  assert.equal(s.t[0], T0);
  assert.equal(s.t[1] - s.t[0], HOUR);
  assert.equal(s.temp.length, 48);
  assert.throws(() => toSeries({}), /no data/);
  assert.throws(() => toSeries({ hourly: { time: [] } }), /no data/);
});

test('conditionsFor: averages over the outing and interpolates within the hour', () => {
  const s = toSeries(fakeResponse());
  const start = T0 + 20 * 24 * HOUR + 10 * HOUR; // day 20, 10:00 UTC → 50°
  const one = conditionsFor(s, start, 60);
  assert.equal(one.tempStartF, 50);
  assert.equal(one.tempEndF, 51);
  assert.equal(one.tempF, 50.5);
  assert.equal(one.windMph, 10);
  assert.equal(one.gustMph, 30);
  assert.equal(one.cloud, 25);
  assert.equal(one.humidity, 60);
  assert.equal(one.wet, 0);
  assert.equal(one.isDay, 0);
  const half = conditionsFor(s, start + 30 * 60e3, 30);
  assert.equal(half.tempStartF, 50.5);
  const afternoon = conditionsFor(s, start + 4 * HOUR, 120); // 14:00–16:00, shower at 15:00
  assert.equal(afternoon.isDay, 1);
  assert.equal(afternoon.pop, 80);
  assert.ok(afternoon.wet > 0.4 && afternoon.wet <= 1, `wet ${afternoon.wet}`);
});

test('conditionsFor: outside the data means "unknown", not a guess', () => {
  const s = toSeries(fakeResponse());
  assert.equal(conditionsFor(s, T0 - 2 * HOUR, 60), null);
  assert.equal(conditionsFor(s, s.t.at(-1) - 20 * 60e3, 60), null);
  assert.ok(conditionsFor(s, s.t.at(-1) - 60 * 60e3, 60));
});

test('acclimationFor: mean of the two weeks before, or null without enough data', () => {
  const s = toSeries(fakeResponse());
  const acc = acclimationFor(s, T0 + 20 * 24 * HOUR);
  assert.ok(Math.abs(acc - 51.5) < 1e-9, `got ${acc}`); // mean of 40…63
  assert.equal(acclimationFor(s, T0 + 5 * 24 * HOUR), null);
  assert.ok(acclimationFor(s, T0 + 10 * 24 * HOUR) != null);
});

test('request addresses ask for Fahrenheit, mph and unix time', () => {
  const loc = { lat: 41.87812, lon: -87.6298 };
  const f = new URL(forecastUrl(loc));
  assert.equal(f.hostname, 'api.open-meteo.com');
  assert.equal(f.searchParams.get('latitude'), '41.878');
  assert.equal(f.searchParams.get('longitude'), '-87.630');
  assert.equal(f.searchParams.get('temperature_unit'), 'fahrenheit');
  assert.equal(f.searchParams.get('wind_speed_unit'), 'mph');
  assert.equal(f.searchParams.get('timeformat'), 'unixtime');
  assert.equal(f.searchParams.get('past_days'), '31');
  assert.ok(f.searchParams.get('hourly').includes('precipitation_probability'));
  const a = new URL(archiveUrl(loc, Date.UTC(2026, 2, 1), Date.UTC(2026, 2, 20)));
  assert.equal(a.hostname, 'archive-api.open-meteo.com');
  assert.equal(a.searchParams.get('start_date'), '2026-03-01');
  assert.equal(a.searchParams.get('end_date'), '2026-03-20');
  assert.ok(!a.searchParams.get('hourly').includes('precipitation_probability'));
});

test('fillEntryFromSeries: fills gaps, keeps what was typed', () => {
  const s = toSeries(fakeResponse());
  const start = T0 + 20 * 24 * HOUR + 10 * HOUR;
  const entry = { start, durationMin: 60, weather: { tempF: 47, source: 'import' }, acclimF: null };
  assert.deepEqual(entryGaps(entry), { acclim: true, weather: true });
  assert.equal(fillEntryFromSeries(entry, s), true);
  assert.equal(entry.weather.tempF, 47);
  assert.equal(entry.weather.feelsF, undefined, 'no looked-up feels-like next to a typed temperature');
  assert.equal(entry.weather.windMph, 10);
  assert.equal(entry.weather.cloud, 25);
  assert.equal(entry.weather.isDay, 0);
  assert.equal(entry.acclimF, 51.5);
  assert.deepEqual(entryGaps(entry), { acclim: false, weather: false });
  assert.equal(fillEntryFromSeries(entry, s), false);
  const early = { start: T0 + HOUR, durationMin: 60, weather: {}, acclimF: null };
  fillEntryFromSeries(early, s);
  assert.equal(early.weather.tempF, 41.5);
  assert.equal(early.weather.feelsF, 37.5);
  assert.equal(early.acclimF, null);
});

test('fillEntryFromSeries: a row with only a date gets the acclimation average and nothing else', () => {
  const s = toSeries(fakeResponse());
  const entry = { start: T0 + 20 * 24 * HOUR + 12 * HOUR, timeGuessed: true, weather: { tempF: 47 }, acclimF: null };
  assert.deepEqual(entryGaps(entry), { acclim: true, weather: false });
  assert.equal(fillEntryFromSeries(entry, s), true);
  assert.deepEqual(entry.weather, { tempF: 47 });
  assert.ok(Math.abs(entry.acclimF - 51.5) < 0.11);
  assert.deepEqual(entryGaps({ start: null, weather: {}, acclimF: null }), { acclim: false, weather: false });
});
