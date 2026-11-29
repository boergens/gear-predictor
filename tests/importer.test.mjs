import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ACTIVITIES, DEFAULT_GEAR } from '../site/js/defaults.js';
import {
  parseTable, guessMapping, convertRows, entriesToCsv, parseComfort, parseDate, matchGear, matchActivity, parseConditions, guessSlot,
} from '../site/js/importer.js';

const NOW = new Date(2026, 10, 28, 9, 0);
let seq = 0;
const options = (more = {}) => ({
  activities: structuredClone(DEFAULT_ACTIVITIES),
  gear: structuredClone(DEFAULT_GEAR),
  newId: () => `id${++seq}`,
  now: NOW,
  ...more,
});
const run = (text, more) => {
  const table = parseTable(text);
  const mapping = guessMapping(table.header, DEFAULT_GEAR);
  return { table, mapping, ...convertRows(table, mapping, options(more)) };
};

test('parseTable: tab-separated paste from a spreadsheet', () => {
  const t = parseTable('Date\tActivity\tTemp\n11/21/2026\tRoad bike\t52\n\n11/22/2026\tRun\t48\n');
  assert.deepEqual(t.header, ['Date', 'Activity', 'Temp']);
  assert.deepEqual(t.rows, [['11/21/2026', 'Road bike', '52'], ['11/22/2026', 'Run', '48']]);
});

test('parseTable: CSV with quotes, embedded commas, newlines and short rows', () => {
  const t = parseTable('a,b,c\r\n"x, y","say ""hi""",3\n"two\nlines",5\n');
  assert.deepEqual(t.rows, [['x, y', 'say "hi"', '3'], ['two\nlines', '5', '']]);
  assert.deepEqual(parseTable('a;b\n1,5;2\n').rows, [['1,5', '2']]);
  assert.deepEqual(parseTable(''), { header: [], rows: [] });
});

test('parseDate: common ways to write a day', () => {
  const ymd = (r) => { const d = new Date(r.ms); return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]; };
  assert.deepEqual(ymd(parseDate('2026-11-21', null, 'MDY', NOW)), [2026, 11, 21, 12, 0]);
  assert.deepEqual(ymd(parseDate('2026-11-21T14:30', null, 'MDY', NOW)), [2026, 11, 21, 14, 30]);
  assert.deepEqual(ymd(parseDate('11/21/2026 2:30 PM', null, 'MDY', NOW)), [2026, 11, 21, 14, 30]);
  assert.deepEqual(ymd(parseDate('11/21/26', '7:05', 'MDY', NOW)), [2026, 11, 21, 7, 5]);
  assert.deepEqual(ymd(parseDate('21/11/2026', null, 'MDY', NOW)), [2026, 11, 21, 12, 0]);
  assert.deepEqual(ymd(parseDate('3/4/2026', null, 'DMY', NOW)), [2026, 4, 3, 12, 0]);
  assert.deepEqual(ymd(parseDate('Nov 21, 2026', '6pm', 'MDY', NOW)), [2026, 11, 21, 18, 0]);
  assert.deepEqual(ymd(parseDate('21 Nov 2026', null, 'MDY', NOW)), [2026, 11, 21, 12, 0]);
  assert.deepEqual(ymd(parseDate('Sat 11/21/2026', null, 'MDY', NOW)), [2026, 11, 21, 12, 0]);
  assert.deepEqual(ymd(parseDate('Saturday, November 21', null, 'MDY', NOW)), [2026, 11, 21, 12, 0]);
  // no year: the most recent such day, never the future
  assert.deepEqual(ymd(parseDate('12/5', null, 'MDY', NOW)), [2025, 12, 5, 12, 0]);
  assert.deepEqual(ymd(parseDate('10/3', null, 'MDY', NOW)), [2026, 10, 3, 12, 0]);
  assert.equal(parseDate('2026-11-21', null, 'MDY', NOW).hasTime, false);
  assert.equal(parseDate('yesterday-ish', null, 'MDY', NOW), null);
  assert.equal(parseDate('', null, 'MDY', NOW), null);
});

test('parseComfort: words, body parts and numbers', () => {
  assert.deepEqual(parseComfort('perfect'), { overall: 0, zones: {} });
  assert.deepEqual(parseComfort('Too cold'), { overall: -2, zones: {} });
  assert.deepEqual(parseComfort('a bit chilly at the start'), { overall: -1, zones: {} });
  assert.deepEqual(parseComfort('slightly too warm'), { overall: 1, zones: {} });
  assert.deepEqual(parseComfort('overheated on the climbs'), { overall: 2, zones: {} });
  assert.deepEqual(parseComfort('warm enough'), { overall: 0, zones: {} });
  assert.deepEqual(parseComfort('not too cold'), { overall: 0, zones: {} });
  assert.deepEqual(parseComfort('good, but hands were freezing'), { overall: 0, zones: { hands: -2 } });
  assert.deepEqual(parseComfort('cold toes'), { overall: 0, zones: { feet: -1 } });
  assert.deepEqual(parseComfort('Comfortable; ears and fingers cold'), { overall: 0, zones: { head: -1, hands: -1 } });
  assert.deepEqual(parseComfort('A bit cold; Hands: Too cold; Upper body: A bit warm'), { overall: -1, zones: { hands: -2, upper: 1 } });
  assert.deepEqual(parseComfort('hands cold and feet fine'), { overall: 0, zones: { hands: -1, feet: 0 } });
  assert.deepEqual(parseComfort('cold early, warm later'), { overall: -1, zones: {} });
  assert.deepEqual(parseComfort('4'), { overall: 1, zones: {} });
  assert.deepEqual(parseComfort('1'), { overall: -2, zones: {} });
  assert.deepEqual(parseComfort('-1', 'signed'), { overall: -1, zones: {} });
  assert.deepEqual(parseComfort('zzz'), { overall: null, zones: {} });
  assert.deepEqual(parseComfort(''), { overall: null, zones: {} });
});

test('matchGear: names people actually type', () => {
  const id = (t) => matchGear(t, DEFAULT_GEAR)?.id ?? null;
  assert.equal(id('full finger gloves'), 'gloves-light');
  assert.equal(id('Fingerless gloves'), 'gloves-fingerless');
  assert.equal(id('insulated arm warmers'), 'arm-warmers-ins');
  assert.equal(id('regular arm warmers'), 'arm-warmers');
  assert.equal(id('arm warmer'), 'arm-warmers');
  assert.equal(id('LS jersey'), 'top-ls');
  assert.equal(id('long sleeves'), 'top-ls');
  assert.equal(id('short sleeve'), 'top-ss');
  assert.equal(id('wind jacket'), 'wind-jacket');
  assert.equal(id('vest'), 'vest');
  assert.equal(id('leg warmers'), 'leg-warmers');
  assert.equal(id('knee warmers'), 'knee-warmers');
  assert.equal(id('thermal tights'), 'tights-thermal');
  assert.equal(id('tights'), 'tights');
  assert.equal(id('ear cover'), 'headband');
  assert.equal(id('booties'), 'booties');
  assert.equal(id('wool socks'), 'socks-wool');
  assert.equal(id('heated insoles'), null);
  assert.equal(id(''), null);
});

test('matchActivity and guessSlot', () => {
  const act = (t) => matchActivity(t, DEFAULT_ACTIVITIES)?.id ?? null;
  assert.equal(act('Road biking'), 'road');
  assert.equal(act('road bike'), 'road');
  assert.equal(act('MTB'), 'mtb');
  assert.equal(act('mountain bike'), 'mtb');
  assert.equal(act('run'), 'run');
  assert.equal(act('Longboard'), 'longboard');
  assert.equal(act('kayak'), null);
  assert.equal(guessSlot('heated gloves'), 'gloves');
  assert.equal(guessSlot('neoprene booties'), 'shoecover');
  assert.equal(guessSlot('rain pants'), 'bottoms');
  assert.equal(guessSlot('down vest'), 'outer');
  assert.equal(guessSlot('heated insoles'), 'socks');
});

test('parseConditions: free text weather', () => {
  assert.deepEqual(parseConditions('55F, sunny, light wind'), { windMph: 8, tempF: 55, cloud: 10, isDay: 1 });
  assert.deepEqual(parseConditions('48, overcast, windy, drizzle'), { windMph: 15, tempF: 48, cloud: 90, isDay: 1, wet: 0.4 });
  assert.deepEqual(parseConditions('cloudy 12mph wind 10C', 'F'), { windMph: 12, tempF: 50, cloud: 90, isDay: 1 });
  assert.deepEqual(parseConditions('60 cloudy'), { tempF: 60, cloud: 90, isDay: 1 });
});

test('a hand-kept sheet imports sensibly', () => {
  const sheet = [
    'Date\tActivity\tTemp\tWeather\tWhat I wore\tComfort\tNotes',
    '11/7/2026\tRoad bike\t58\tsunny, calm\tSS jersey, arm warmers, fingerless gloves\tperfect\tflat loop',
    '11/14/2026\tRoad bike\t49\tcloudy, windy\tLS jersey, base layer, vest, knee warmers, full finger gloves\ta bit cold, hands freezing\t',
    '11/15/2026\tMTB\t52\tpartly sunny\tlong sleeve, shorts, heated insoles\tgood\t',
    '11/20/2026\tRun\t41\tclear, light wind\tlong sleeve, tights, gloves, headband\tslightly too warm\ttempo',
    '\tRun\t\t\t\t\t',
  ].join('\n');
  const out = run(sheet);
  assert.deepEqual(out.mapping.map((m) => m.field), ['date', 'activity', 'temp', 'conditions', 'gear', 'comfort', 'notes']);
  assert.equal(out.entries.length, 4);
  assert.equal(out.skipped, 1);
  const [a, b, c, d] = out.entries;
  assert.equal(a.activity, 'road');
  assert.equal(new Date(a.start).getDate(), 7);
  assert.equal(a.timeGuessed, true);
  assert.deepEqual(a.weather, { source: 'import', windMph: 2, cloud: 10, isDay: 1, tempF: 58 });
  assert.deepEqual(a.gear, ['top-ss', 'arm-warmers', 'gloves-fingerless']);
  assert.deepEqual(a.comfort, { overall: 0, zones: {} });
  assert.equal(a.notes, 'flat loop');
  assert.deepEqual(b.gear, ['top-ls', 'base', 'vest', 'knee-warmers', 'gloves-light']);
  assert.deepEqual(b.comfort, { overall: -1, zones: { hands: -2 } });
  assert.equal(b.weather.windMph, 15);
  assert.equal(c.activity, 'mtb');
  assert.equal(out.newGear.length, 1);
  assert.equal(out.newGear[0].name, 'Heated insoles');
  assert.equal(out.newGear[0].review, true);
  assert.ok(c.gear.includes(out.newGear[0].id));
  assert.equal(d.activity, 'run');
  assert.deepEqual(d.comfort, { overall: 1, zones: {} });
  assert.deepEqual(d.gear, ['top-ls', 'tights', 'gloves-light', 'headband']);
  assert.equal(out.newActivities.length, 0);
});

test('one column per gear item, Celsius, numeric ratings, unknown activity', () => {
  const sheet = [
    'Day,Sport,Temp (°C),Wind (km/h),Arm warmers,Vest,Knee warmers,Rating',
    '21/11/2026,Gravel ride,10,16,x,x,,3',
    '22/11/2026,Gravel ride,4,8,x,yes,x,2',
  ].join('\n');
  const out = run(sheet);
  assert.deepEqual(out.mapping.map((m) => m.field), ['date', 'activity', 'temp', 'wind', 'gearflag', 'gearflag', 'gearflag', 'comfort']);
  assert.equal(out.entries.length, 2);
  assert.equal(out.newActivities.length, 1);
  assert.equal(out.newActivities[0].name, 'Gravel ride');
  assert.equal(out.newActivities[0].profile, 'mtb');
  const [a, b] = out.entries;
  assert.equal(a.weather.tempF, 50);
  assert.ok(Math.abs(a.weather.windMph - 9.94) < 0.01);
  assert.deepEqual(a.gear, ['arm-warmers', 'vest']);
  assert.deepEqual(b.gear, ['arm-warmers', 'vest', 'knee-warmers']);
  assert.equal(a.comfort.overall, 0);
  assert.equal(b.comfort.overall, -1);
  assert.equal(new Date(a.start).getMonth(), 10);
  assert.equal(new Date(a.start).getDate(), 21);
});

test('no activity column: the chosen default is used; unreadable ratings become notes', () => {
  const out = run('Date,Temp,Gear,How it felt\n2026-11-01,50,"vest, arm warmers",meh\n', { defaultActivity: 'road' });
  assert.equal(out.entries[0].activity, 'road');
  assert.equal(out.entries[0].comfort.overall, null);
  assert.equal(out.entries[0].notes, 'meh');
  assert.equal(out.warnings.length, 1);
  assert.equal(run('Date,Temp\n2026-11-01,50\n').entries.length, 0);
});

test('export reads back in unchanged', () => {
  const state = {
    activities: DEFAULT_ACTIVITIES,
    gear: DEFAULT_GEAR,
    entries: [
      {
        id: 'a', activity: 'road', start: new Date(2026, 10, 21, 14, 30).getTime(), durationMin: 90, effort: 1,
        weather: { tempF: 52.3, feelsF: 47, windMph: 9.5, gustMph: 18, humidity: 60, cloud: 75, isDay: 1, wet: 0 },
        acclimF: 44.2, gear: ['top-ls', 'base', 'vest', 'shorts', 'knee-warmers', 'gloves-light'],
        comfort: { overall: -1, zones: { hands: -2, head: 0 } }, notes: 'windy on the way back, "fun"',
      },
      {
        id: 'b', activity: 'run', start: new Date(2026, 10, 22, 6, 0).getTime(), durationMin: 45, effort: -1,
        weather: { tempF: 38, windMph: 3, cloud: 20, isDay: 0, wet: 1 }, acclimF: null,
        gear: ['top-thermal', 'tights'], comfort: { overall: 0, zones: {} }, notes: '',
      },
    ],
  };
  const csv = entriesToCsv(state);
  const out = run(csv);
  assert.equal(out.warnings.length, 0, out.warnings.join('\n'));
  assert.equal(out.entries.length, 2);
  assert.equal(out.newGear.length, 0);
  for (const [i, src] of state.entries.entries()) {
    const got = out.entries[i];
    assert.equal(got.activity, src.activity);
    assert.equal(got.start, src.start);
    assert.equal(got.durationMin, src.durationMin);
    assert.equal(got.effort, src.effort);
    assert.deepEqual(got.gear, src.gear);
    assert.deepEqual(got.comfort, src.comfort);
    assert.equal(got.notes, src.notes);
    assert.equal(got.acclimF, src.acclimF);
    for (const k of ['tempF', 'feelsF', 'windMph', 'gustMph', 'humidity', 'cloud']) assert.equal(got.weather[k] ?? null, src.weather[k] ?? null, k);
    assert.equal(got.weather.wet, src.weather.wet);
  }
  assert.equal(out.entries[1].weather.isDay, 0);
});
