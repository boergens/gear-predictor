import test from 'node:test';
import assert from 'node:assert/strict';

// store.js keeps a copy in localStorage; give it one that lives in memory.
const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
  key: (i) => [...memory.keys()][i] ?? null,
  get length() { return memory.size; },
};
const { normalize, defaultState, mergeBackup, addActivity, store, rememberUser, rememberedUser } = await import('../site/js/store.js');
const saved = (id) => JSON.parse(memory.get(`gearPredictor.v2.${id}`));

test('a fresh start has the four activities, the gear list and no entries', () => {
  const s = defaultState();
  assert.deepEqual(s.activities.map((a) => a.id), ['run', 'road', 'mtb', 'longboard']);
  assert.ok(s.gear.length > 20);
  assert.equal(s.entries.length, 0);
  assert.deepEqual(s.settings.units, { temp: 'F', wind: 'mph' });
});

test('normalize repairs damaged or partial data instead of failing', () => {
  assert.deepEqual(normalize(null), defaultState());
  assert.deepEqual(normalize('nonsense'), defaultState());
  const s = normalize({
    settings: { units: { temp: 'C' }, lastActivity: 'gone' },
    activities: [{ id: 'x', name: 'Ski touring', profile: 'not-a-profile' }, { name: 'no id' }],
    gear: [{ id: 'g1', name: 'Shell', slot: 'outer', warmth: '2.5' }, { id: 'g2', name: 'Bad slot', slot: 'nowhere', warmth: 1 }],
    entries: [{ id: 'e1', activity: 'x' }, null, { activity: 'x' }],
    plan: { activity: 'gone', startMs: 1, gear: [] },
  });
  assert.deepEqual(s.settings.units, { temp: 'C', wind: 'mph' });
  assert.equal(s.settings.lastActivity, 'x');
  assert.deepEqual(s.activities, [{ id: 'x', name: 'Ski touring', profile: 'mtb' }]);
  assert.deepEqual(s.gear, [{ id: 'g1', name: 'Shell', slot: 'outer', warmth: 2.5, acts: null }]);
  assert.equal(s.entries.length, 1);
  assert.deepEqual(s.entries[0].comfort, { overall: null, zones: {} });
  assert.deepEqual(s.entries[0].gear, []);
  assert.equal(s.plan, null);
});

test('normalize drops records whose id the server would not accept', () => {
  const s = normalize({ entries: [{ id: 'ok-1' }, { id: 'has space' }, { id: 7 }, { id: 'x'.repeat(65) }], gear: [{ id: 'a/b', name: 'Odd', slot: 'top', warmth: 1 }] });
  assert.deepEqual(s.entries.map((e) => e.id), ['ok-1']);
  assert.equal(s.gear.length, 0);
});

test('a new account starts with the standard lists, all waiting to be uploaded', () => {
  assert.equal(store.open('u1'), false, 'nothing kept in this browser yet');
  store.begin({ rev: 0, records: [] });
  const d = defaultState();
  assert.equal(store.pending, 1 + d.activities.length + d.gear.length);
  assert.deepEqual(saved('u1').state.gear, d.gear);
});

test('commit saves, notes what to upload, and what was saved loads back the same', () => {
  store.settle({ rev: 1, records: [] }, store.outgoing().sent); // the server took everything
  assert.equal(store.pending, 0);
  let nudged = 0;
  store.onChange(() => nudged++);
  store.commit((s) => {
    s.entries.push({ id: 'a', activity: 'run', start: 5, gear: ['top-ls'], weather: { tempF: 40 }, comfort: { overall: 0, zones: {} } });
    s.settings.runs = 'cold';
  });
  assert.equal(nudged, 1);
  assert.deepEqual(Object.keys(store.meta.dirty).sort(), ['entry:a', 'settings:main']);
  store.commit(() => {}); // nothing changed: nothing more to upload, nobody nudged
  assert.equal(nudged, 1);
  const copy = saved('u1');
  assert.equal(copy.sync.cursor, 1);
  assert.deepEqual(Object.keys(copy.sync.dirty).sort(), ['entry:a', 'settings:main']);
  const state = normalize(copy.state);
  assert.equal(state.entries.length, 1);
  assert.equal(state.settings.runs, 'cold');
  assert.deepEqual(state.entries[0].gear, ['top-ls']);
  // a reload of the page finds the same state and the same pending uploads
  assert.equal(store.open('u1'), true);
  assert.equal(store.state.entries[0].id, 'a');
  assert.equal(store.pending, 2);
});

test('changes from another device are taken in and redraw the page', () => {
  let redraws = 0;
  const stop = store.subscribe((_s, info) => { if (info?.remote) redraws++; });
  const sent = store.outgoing().sent;
  const result = store.settle({ rev: 5, records: [
    { kind: 'entry', id: 'b', updatedAt: 9e12, deleted: false, body: { id: 'b', activity: 'road', gear: [] } },
    { kind: 'gear', id: 'vest', updatedAt: 9e12, deleted: true, body: null },
    { kind: 'activity', id: 'ski', updatedAt: 9e12, deleted: false, body: { id: 'ski', name: 'Ski touring', profile: 'mtb' } },
  ] }, sent);
  stop();
  assert.equal(result.adopted, 3);
  assert.equal(redraws, 1);
  assert.equal(store.pending, 0);
  assert.deepEqual(store.state.entries.map((e) => e.id).sort(), ['a', 'b']);
  assert.deepEqual(store.state.entries.find((e) => e.id === 'b').comfort, { overall: null, zones: {} }, 'repaired like any stored entry');
  assert.ok(!store.state.gear.some((g) => g.id === 'vest'));
  assert.deepEqual(store.state.activities.map((a) => a.id), ['run', 'road', 'mtb', 'longboard', 'ski'], 'built-in activities first');
  store.commit(() => {});
  assert.equal(store.pending, 0, 'what came from the server is not uploaded again');
});

test('erasing everything deletes the outings in the account too', () => {
  store.replace(defaultState());
  const { changes } = store.outgoing();
  assert.deepEqual(changes.filter((c) => c.deleted).map((c) => `${c.kind}:${c.id}`).sort(), ['activity:ski', 'entry:a', 'entry:b']);
  assert.ok(changes.some((c) => c.kind === 'gear' && c.id === 'vest' && c.body), 'the standard vest is back');
});

test('a browser keeps one account: opening another removes the first copy; closing removes its own', () => {
  assert.equal(store.open('u2'), false);
  assert.equal(memory.has('gearPredictor.v2.u1'), false);
  store.begin({ rev: 3, records: [{ kind: 'entry', id: 'z', updatedAt: 1, deleted: false, body: { id: 'z', activity: 'run' } }] });
  assert.equal(store.pending, 0, 'an existing account is taken as it is, nothing uploaded');
  assert.equal(store.meta.cursor, 3);
  assert.deepEqual(store.state.gear, [], 'no standard gear is mixed into an existing account');
  assert.ok(memory.has('gearPredictor.v2.u2'));
  store.close();
  assert.equal(memory.has('gearPredictor.v2.u2'), false);
  rememberUser({ id: 'u2', email: 'a@example.test', extra: 1 });
  assert.deepEqual(rememberedUser(), { id: 'u2', email: 'a@example.test' });
  rememberUser(null);
  assert.equal(rememberedUser(), null);
});

test('a new activity starts with the gear of the kind it dresses like', () => {
  const s = defaultState();
  const gravel = addActivity(s, ' Gravel ', 'road');
  assert.equal(gravel.name, 'Gravel');
  assert.ok(s.gear.find((g) => g.id === 'arm-warmers').acts.includes(gravel.id));
  assert.ok(!s.gear.find((g) => g.id === 'hoodie').acts.includes(gravel.id));
  assert.equal(s.gear.find((g) => g.id === 'top-ls').acts, null);
});

test('merging a backup adds new outings and keeps the newer copy of shared ones', () => {
  const mine = defaultState();
  mine.entries.push({ id: 'a', activity: 'run', notes: 'old', updatedAt: 1, gear: [], weather: {}, comfort: { overall: 0, zones: {} } });
  const backup = defaultState();
  backup.entries.push({ id: 'a', activity: 'run', notes: 'new', updatedAt: 2, gear: [], weather: {}, comfort: { overall: 1, zones: {} } });
  backup.entries.push({ id: 'b', activity: 'road', updatedAt: 1, gear: ['custom'], weather: {}, comfort: { overall: 0, zones: {} } });
  backup.gear.push({ id: 'custom', name: 'Gabba', slot: 'top', warmth: 2, acts: null });
  assert.equal(mergeBackup(mine, backup), 1);
  assert.equal(mine.entries.length, 2);
  assert.equal(mine.entries.find((e) => e.id === 'a').notes, 'new');
  assert.ok(mine.gear.some((g) => g.id === 'custom'));
  assert.equal(mergeBackup(mine, backup), 0);
});
