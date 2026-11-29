import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_ACTIVITIES, DEFAULT_GEAR, ZONES } from '../site/js/defaults.js';
import { recommend, similarEntries, cheatSheet, zoneWarmth } from '../site/js/model.js';

const baseState = (entries = [], settings = {}) => ({
  settings: { runs: 'neutral', ...settings },
  activities: structuredClone(DEFAULT_ACTIVITIES),
  gear: structuredClone(DEFAULT_GEAR),
  entries,
});

const cond = (tempF, more = {}) => ({ tempF, windMph: 6, sun: 0.5, wet: 0, acclimF: null, effort: 0, ...more });

let nextId = 1;
const entry = (activity, tempF, gear, overall, more = {}) => ({
  id: `e${nextId++}`,
  activity,
  start: '2026-11-01T10:00',
  effort: 0,
  weather: { tempF, windMph: 6, cloud: 50, isDay: 1, wet: 0, ...(more.weather || {}) },
  acclimF: more.acclimF ?? null,
  gear,
  comfort: { overall, zones: more.zones || {} },
});

const gearById = new Map(DEFAULT_GEAR.map((g) => [g.id, g]));
const warmth = (rec, zone) => zoneWarmth(rec.outfit, gearById, zone);
const total = (rec) => ZONES.reduce((s, z) => s + warmth(rec, z.id), 0);

test('no history: warm day needs only the summer kit', () => {
  const rec = recommend(baseState(), 'road', cond(76, { sun: 1 }));
  assert.deepEqual([...rec.outfit].sort(), ['shorts', 'top-ss']);
  assert.equal(rec.minimal, true);
  assert.equal(rec.confidence, 'none');
});

test('no history: a 55°F road ride gets sensible layers', () => {
  const rec = recommend(baseState(), 'road', cond(55));
  assert.ok(warmth(rec, 'upper') >= 1.5 && warmth(rec, 'upper') <= 3, `upper ${warmth(rec, 'upper')}`);
  assert.ok(warmth(rec, 'legs') >= 1, 'something on the knees');
  assert.ok(rec.outfit.includes('gloves-fingerless') || rec.outfit.includes('gloves-light'), 'gloves');
  assert.equal(warmth(rec, 'head'), 0);
  assert.ok(recommend(baseState(), 'road', cond(50)).outfit.includes('gloves-light'), 'full-finger gloves by 50');
});

test('no history: layers are added in a sensible order', () => {
  const state = baseState();
  const at = (activity, t) => [...recommend(state, activity, cond(t)).outfit].sort().join(',');
  assert.equal(at('road', 60), 'arm-warmers,shorts,top-ss');
  assert.equal(at('run', 50), 'shorts,top-ls');
  for (const activity of ['road', 'mtb', 'run']) {
    for (let t = 20; t <= 75; t++) {
      const outfit = recommend(state, activity, cond(t)).outfit;
      const armsCovered = outfit.some((id) => ['top-ls', 'top-thermal', 'arm-warmers', 'arm-warmers-ins'].includes(id));
      const jacket = outfit.some((id) => ['vest', 'wind-jacket', 'jacket-thermal'].includes(id));
      assert.ok(!jacket || armsCovered, `${activity} at ${t}: jacket over bare arms (${outfit})`);
      // a heavy jacket goes over a real layer, never over a bare short-sleeve top
      if (outfit.includes('jacket-thermal')) assert.ok(outfit.includes('top-thermal') || outfit.includes('top-ls'), `${activity} at ${t}: ${outfit}`);
    }
  }
});

test('no history: every activity dresses warmer as it gets colder', () => {
  for (const a of DEFAULT_ACTIVITIES) {
    const sheet = cheatSheet(baseState(), a.id);
    for (let i = 1; i < sheet.length; i++) {
      assert.ok(total(sheet[i].rec) >= total(sheet[i - 1].rec) - 1e-9, `${a.id} at ${sheet[i].tempF}`);
    }
    assert.ok(total(sheet.at(-1).rec) > total(sheet[0].rec) + 4, `${a.id} spans a real range`);
  }
});

test('running needs less than road biking at the same temperature', () => {
  const state = baseState();
  assert.ok(total(recommend(state, 'run', cond(45))) < total(recommend(state, 'road', cond(45))));
});

test('never arm warmers under long sleeves, never leg warmers over tights', () => {
  const state = baseState();
  for (let t = 20; t <= 75; t += 1) {
    const { outfit } = recommend(state, 'road', cond(t));
    const longSleeves = outfit.some((id) => id === 'top-ls' || id === 'top-thermal');
    const armWarmers = outfit.some((id) => id.startsWith('arm-warmers'));
    assert.ok(!(longSleeves && armWarmers), `arms at ${t}: ${outfit}`);
    const tights = outfit.some((id) => ['tights', 'tights-thermal', 'knickers', 'pants'].includes(id));
    const legWarmers = outfit.some((id) => id === 'knee-warmers' || id === 'leg-warmers');
    assert.ok(!(tights && legWarmers), `legs at ${t}: ${outfit}`);
    assert.equal(outfit.filter((id) => gearById.get(id).slot === 'top').length, 1);
    assert.equal(outfit.filter((id) => gearById.get(id).slot === 'bottoms').length, 1);
  }
});

test('gear limited to other activities is not recommended', () => {
  const rec = recommend(baseState(), 'run', cond(30));
  assert.ok(!rec.outfit.some((id) => ['arm-warmers', 'knee-warmers', 'leg-warmers', 'booties', 'toe-covers'].includes(id)));
});

test('wind, shade, rain and an easy effort each ask for more', () => {
  const state = baseState();
  const need = (c) => recommend(state, 'road', c).zones.upper.need;
  const ref = need(cond(52));
  assert.ok(need(cond(52, { windMph: 20 })) > ref);
  assert.ok(need(cond(52, { sun: 0 })) > ref);
  assert.ok(need(cond(52, { sun: 1 })) < ref);
  assert.ok(need(cond(52, { wet: 1 })) > ref);
  assert.ok(need(cond(52, { effort: -1 })) > ref);
  assert.ok(need(cond(52, { effort: 1 })) < ref);
});

test('acclimation: 60°F in the fall needs more than 60°F in the spring', () => {
  const state = baseState();
  const fall = recommend(state, 'road', cond(60, { acclimF: 78 }));
  const spring = recommend(state, 'road', cond(60, { acclimF: 42 }));
  assert.ok(fall.zones.upper.need > spring.zones.upper.need + 0.5);
  assert.ok(fall.feels.tempF < spring.feels.tempF);
});

test('"I run cold" asks for more than "I run hot"', () => {
  const cold = recommend(baseState([], { runs: 'cold' }), 'run', cond(48));
  const hot = recommend(baseState([], { runs: 'hot' }), 'run', cond(48));
  assert.ok(cold.zones.upper.need > hot.zones.upper.need + 0.5);
});

test('learning: being a bit cold in the suggested outfit adds warmth next time', () => {
  const before = recommend(baseState(), 'road', cond(55));
  const logged = [1, 2, 3].map(() => entry('road', 55, before.outfit, -1));
  const after = recommend(baseState(logged), 'road', cond(55));
  assert.ok(warmth(after, 'upper') > warmth(before, 'upper'), `${warmth(before, 'upper')} -> ${warmth(after, 'upper')}`);
  assert.ok(after.zones.upper.need > before.zones.upper.need + 0.4);
  assert.equal(after.confidence, 'high');
  assert.equal(after.historyCount, 3);
});

test('learning: being too hot in the suggested outfit removes warmth next time', () => {
  const before = recommend(baseState(), 'run', cond(40));
  const logged = [1, 2, 3].map(() => entry('run', 40, before.outfit, 2));
  const after = recommend(baseState(logged), 'run', cond(40));
  assert.ok(warmth(after, 'upper') < warmth(before, 'upper'));
});

test('learning: cold hands change the gloves and leave the rest alone', () => {
  const before = recommend(baseState(), 'road', cond(50));
  assert.ok(before.outfit.includes('gloves-light'));
  const logged = [1, 2, 3].map(() => entry('road', 50, before.outfit, 0, { zones: { hands: -2 } }));
  const after = recommend(baseState(logged), 'road', cond(50));
  assert.ok(warmth(after, 'hands') >= 2, `hands ${warmth(after, 'hands')}`);
  assert.equal(warmth(after, 'upper'), warmth(before, 'upper'));
  assert.equal(warmth(after, 'legs'), warmth(before, 'legs'));
});

test('learning: one activity does not leak into another', () => {
  const logged = [1, 2, 3, 4].map(() => entry('run', 45, ['top-ss', 'shorts'], 0));
  const state = baseState(logged);
  assert.deepEqual(recommend(state, 'road', cond(45)).outfit, recommend(baseState(), 'road', cond(45)).outfit);
  assert.equal(recommend(state, 'road', cond(45)).confidence, 'none');
});

test('comfortable history is reproduced, and interpolated between points', () => {
  const kit50 = ['top-ls', 'base', 'vest', 'shorts', 'knee-warmers', 'gloves-light'];
  const kit65 = ['top-ss', 'shorts', 'gloves-fingerless'];
  const logged = [
    ...[1, 2, 3].map(() => entry('road', 50, kit50, 0)),
    ...[1, 2, 3].map(() => entry('road', 65, kit65, 0)),
  ];
  const state = baseState(logged);
  assert.deepEqual([...recommend(state, 'road', cond(50)).outfit].sort(), [...kit50].sort());
  assert.deepEqual([...recommend(state, 'road', cond(65)).outfit].sort(), [...kit65].sort());
  const mid = recommend(state, 'road', cond(57));
  assert.ok(warmth(mid, 'upper') > 0 && warmth(mid, 'upper') < 3, `upper ${warmth(mid, 'upper')}`);
});

test('summer entries in minimal kit do not erase cold-weather advice', () => {
  const summer = Array.from({ length: 12 }, (_, i) => entry('road', 74 + (i % 5), ['top-ss', 'shorts'], 0));
  const cool = recommend(baseState(summer), 'road', cond(48));
  assert.ok(warmth(cool, 'upper') >= 2, `upper ${warmth(cool, 'upper')}`);
  assert.ok(warmth(cool, 'legs') >= 1);
});

test('extrapolates below the coldest logged outing', () => {
  const logged = [1, 2, 3].map(() => entry('road', 55, ['top-ss', 'arm-warmers', 'shorts'], 0));
  const state = baseState(logged);
  assert.ok(total(recommend(state, 'road', cond(35))) > total(recommend(state, 'road', cond(55))) + 3);
});

test('rain jacket only when it rains', () => {
  const state = baseState();
  for (let t = 30; t <= 70; t += 5) assert.ok(!recommend(state, 'road', cond(t)).outfit.includes('rain-jacket'));
  assert.ok(recommend(state, 'road', cond(50, { wet: 1 })).outfit.includes('rain-jacket'));
});

test('hidden gear is skipped but still counts in history', () => {
  const state = baseState();
  state.gear.find((g) => g.id === 'gloves-light').hidden = true;
  assert.ok(!recommend(state, 'road', cond(52)).outfit.includes('gloves-light'));
});

test('imported gear nobody has checked is not recommended, but counts in history', () => {
  const state = baseState();
  state.gear.push({ id: 'mystery', name: 'Mystery layer', slot: 'outer', warmth: 1, acts: null, review: true });
  for (let t = 30; t <= 70; t += 2) assert.ok(!recommend(state, 'run', cond(t)).outfit.includes('mystery'));
  const logged = [1, 2, 3].map(() => entry('run', 50, ['top-ss', 'mystery', 'shorts'], 0));
  const withReview = baseState(logged);
  withReview.gear.push({ id: 'mystery', name: 'Mystery layer', slot: 'outer', warmth: 3, acts: null, review: true });
  const rec = recommend(withReview, 'run', cond(50));
  assert.ok(!rec.outfit.includes('mystery'));
  assert.ok(warmth(rec, 'upper') >= 2, 'its warmth still taught the model what 50°F needs');
});

test('closest matches come first and unrelated ones are dropped', () => {
  const logged = [
    entry('road', 54, ['top-ls', 'shorts'], 0),
    entry('road', 47, ['top-thermal', 'tights'], 0),
    entry('road', 80, ['top-ss', 'shorts'], 0),
    entry('run', 54, ['top-ss', 'shorts'], 0),
  ];
  const matches = similarEntries(logged, 'road', cond(55));
  assert.equal(matches[0].entry.weather.tempF, 54);
  assert.equal(matches[1].entry.weather.tempF, 47);
  assert.equal(matches.length, 2);
  assert.ok(matches[0].sim > 0.9);
});

test('entries without a temperature or a rating do no harm', () => {
  const logged = [
    { id: 'x1', activity: 'road', gear: ['top-ls'], comfort: { overall: null, zones: {} }, weather: {} },
    { id: 'x2', activity: 'road', gear: ['top-ls', 'shorts'], comfort: { overall: null, zones: {} }, weather: { tempF: 58 } },
    { id: 'x3', activity: 'road', gear: ['gone-item'], comfort: { overall: 0, zones: {} }, weather: { tempF: 58 } },
  ];
  const rec = recommend(baseState(logged), 'road', cond(58));
  assert.ok(rec.outfit.length >= 2);
  assert.ok(Number.isFinite(rec.feels.tempF));
  assert.equal(rec.historyCount, 2);
});
