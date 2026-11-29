import test from 'node:test';
import assert from 'node:assert/strict';
import { flatten, track, outgoing, settle, newMeta, stateFromRecords, sortLists, applyRecord } from '../site/js/sync.js';

const entry = (id, notes = '') => ({ id, activity: 'run', notes });
const fresh = () => ({ settings: { runs: 'neutral' }, activities: [{ id: 'run', name: 'Running', profile: 'run' }], gear: [{ id: 'vest', name: 'Vest', slot: 'outer', warmth: 1 }], entries: [entry('a')], plan: null });

// a device whose records are all known to the server already
function device(state = fresh()) {
  const d = { state, meta: newMeta(), flat: flatten(state) };
  d.change = (fn, now) => { fn(d.state); const t = track(d.meta, d.flat, d.state, now); d.flat = t.flat; return t.changed; };
  return d;
}

test('flatten: one record per outing, gear item and activity, plus settings; a plan only when there is one', () => {
  const s = fresh();
  assert.deepEqual([...flatten(s).keys()].sort(), ['activity:run', 'entry:a', 'gear:vest', 'settings:main']);
  s.plan = { activity: 'run' };
  assert.equal(flatten(s).get('plan:main'), '{"activity":"run"}');
});

test('track: only what differs is marked, deletions included', () => {
  const d = device();
  assert.equal(d.change(() => {}, 1000), 0);
  assert.equal(d.change((s) => { s.entries[0].notes = 'windy'; s.entries.push(entry('b')); s.gear = []; }, 1000), 3);
  assert.deepEqual(d.meta.dirty, { 'entry:a': 1000, 'entry:b': 1000, 'gear:vest': 1000 });
  const { changes, sent } = outgoing(d.meta, d.flat);
  assert.deepEqual(sent, d.meta.dirty);
  assert.deepEqual(changes.find((c) => c.id === 'vest'), { kind: 'gear', id: 'vest', updatedAt: 1000, deleted: true });
  assert.deepEqual(changes.find((c) => c.id === 'a'), { kind: 'entry', id: 'a', updatedAt: 1000, body: { id: 'a', activity: 'run', notes: 'windy' } });
});

test('track: a change is always later than the version it changed, even if this clock runs behind', () => {
  const d = device();
  d.meta.known['entry:a'] = 5000; // the version from the server carries a later time than "now" here
  d.change((s) => { s.entries[0].notes = 'edited'; }, 1000);
  assert.equal(d.meta.dirty['entry:a'], 5001);
  d.change((s) => { s.entries[0].notes = 'edited again'; }, 1001);
  assert.equal(d.meta.dirty['entry:a'], 5002);
});

test('outgoing: big uploads go in pieces', () => {
  const d = device();
  d.change((s) => { for (let i = 0; i < 450; i++) s.entries.push(entry(`e${i}`, 'x'.repeat(100))); }, 1);
  assert.equal(outgoing(d.meta, d.flat).changes.length, 200);
  assert.equal(outgoing(d.meta, d.flat, { max: 1000, maxChars: 5000 }).changes.length < 60, true);
  assert.equal(outgoing(d.meta, d.flat, { max: 1000, maxChars: 10 }).changes.length, 1, 'never nothing');
});

test('settle: accepted uploads are done; the cursor moves on', () => {
  const d = device();
  d.change((s) => { s.entries[0].notes = 'mine'; }, 1000);
  const { sent } = outgoing(d.meta, d.flat);
  const r = settle(d.meta, d.state, { rev: 7, records: [], refused: [] }, sent);
  assert.deepEqual(r, { adopted: 0, refused: 0 });
  assert.deepEqual(d.meta.dirty, {});
  assert.equal(d.meta.cursor, 7);
});

test('settle: if the server holds a later change, that one is taken', () => {
  const d = device();
  d.change((s) => { s.entries[0].notes = 'mine'; }, 1000);
  const { sent } = outgoing(d.meta, d.flat);
  settle(d.meta, d.state, { rev: 8, records: [{ kind: 'entry', id: 'a', updatedAt: 2000, deleted: false, body: entry('a', 'theirs') }] }, sent);
  assert.equal(d.state.entries[0].notes, 'theirs');
  assert.deepEqual(d.meta.dirty, {});
  assert.equal(d.meta.known['entry:a'], 2000);
});

test('settle: something changed again while the upload was on its way stays to be uploaded', () => {
  const d = device();
  d.change((s) => { s.entries[0].notes = 'first'; }, 1000);
  const { sent } = outgoing(d.meta, d.flat);
  d.change((s) => { s.entries[0].notes = 'second'; }, 1500); // typed during the request
  settle(d.meta, d.state, { rev: 9, records: [] }, sent);
  assert.deepEqual(d.meta.dirty, { 'entry:a': 1500 });
  // ...and an older version arriving from elsewhere does not overwrite it
  settle(d.meta, d.state, { rev: 10, records: [{ kind: 'entry', id: 'a', updatedAt: 1200, deleted: false, body: entry('a', 'older') }] }, {});
  assert.equal(d.state.entries[0].notes, 'second');
  assert.deepEqual(d.meta.dirty, { 'entry:a': 1500 });
  // ...but a later one does
  settle(d.meta, d.state, { rev: 11, records: [{ kind: 'entry', id: 'a', updatedAt: 1600, deleted: false, body: entry('a', 'newest') }] }, {});
  assert.equal(d.state.entries[0].notes, 'newest');
  assert.deepEqual(d.meta.dirty, {});
});

test('settle: new records, deletions, settings and plan from another device', () => {
  const d = device();
  const r = settle(d.meta, d.state, { rev: 3, records: [
    { kind: 'entry', id: 'n', updatedAt: 10, deleted: false, body: entry('n') },
    { kind: 'entry', id: 'a', updatedAt: 10, deleted: true, body: null },
    { kind: 'entry', id: 'never-seen', updatedAt: 10, deleted: true, body: null },
    { kind: 'settings', id: 'main', updatedAt: 10, deleted: false, body: { runs: 'cold' } },
    { kind: 'plan', id: 'main', updatedAt: 10, deleted: false, body: { activity: 'run', gear: [] } },
    { kind: 'surprise', id: 'x', updatedAt: 10, deleted: false, body: {} },
  ] });
  assert.equal(r.adopted, 6);
  assert.deepEqual(d.state.entries.map((e) => e.id), ['n']);
  assert.equal(d.state.settings.runs, 'cold');
  assert.deepEqual(d.state.plan, { activity: 'run', gear: [] });
  settle(d.meta, d.state, { rev: 4, records: [{ kind: 'plan', id: 'main', updatedAt: 11, deleted: true, body: null }] });
  assert.equal(d.state.plan, null);
});

test('settle: a record the server refuses is not offered again', () => {
  const d = device();
  d.change((s) => { s.entries[0].notes = 'x'; s.entries.push(entry('huge')); }, 1000);
  const { sent } = outgoing(d.meta, d.flat);
  const r = settle(d.meta, d.state, { rev: 2, records: [], refused: [{ kind: 'entry', id: 'huge', reason: 'too large' }] }, sent);
  assert.equal(r.refused, 1);
  assert.deepEqual(d.meta.dirty, {});
  assert.ok(d.state.entries.some((e) => e.id === 'huge'), 'it stays on this device');
});

test('applyRecord: the key decides the id', () => {
  const s = fresh();
  applyRecord(s, 'entry', 'q', { id: 'something-else', notes: 'n' });
  assert.equal(s.entries.at(-1).id, 'q');
});

test('stateFromRecords: live records only, with the time of each remembered', () => {
  const { state, meta } = stateFromRecords([
    { kind: 'gear', id: 'vest', updatedAt: 5, deleted: false, body: { id: 'vest', name: 'Vest', slot: 'outer', warmth: 1 } },
    { kind: 'entry', id: 'gone', updatedAt: 6, deleted: true, body: null },
    { kind: 'settings', id: 'main', updatedAt: 7, deleted: false, body: { runs: 'hot' } },
  ]);
  assert.deepEqual(state.gear.map((g) => g.id), ['vest']);
  assert.deepEqual(state.entries, []);
  assert.equal(state.settings.runs, 'hot');
  assert.deepEqual(meta.known, { 'gear:vest': 5, 'entry:gone': 6, 'settings:main': 7 });
  assert.deepEqual(meta.dirty, {});
});

test('sortLists: the same order whatever order the records arrived in', () => {
  const gear = [
    { id: 'g3', name: 'Wind jacket', slot: 'outer', warmth: 1.5 },
    { id: 'g1', name: 'Thin cap', slot: 'head', warmth: 2 },
    { id: 'g2', name: 'Rain jacket', slot: 'outer', warmth: 1.5 },
    { id: 'g4', name: 'Headband', slot: 'head', warmth: 1 },
  ];
  const activities = [
    { id: 'zz', name: 'Gravel', profile: 'road', created: 20 },
    { id: 'mtb', name: 'Mountain biking', profile: 'mtb' },
    { id: 'aa', name: 'Ski touring', profile: 'mtb', created: 10 },
    { id: 'run', name: 'Running', profile: 'run' },
  ];
  const one = sortLists({ gear: [...gear], activities: [...activities] });
  const two = sortLists({ gear: [...gear].reverse(), activities: [...activities].reverse() });
  assert.deepEqual(one, two);
  assert.deepEqual(one.gear.map((g) => g.id), ['g4', 'g1', 'g2', 'g3']);
  assert.deepEqual(one.activities.map((a) => a.id), ['run', 'mtb', 'aa', 'zz']);
});
