// The real API, end to end: starts the site with `wrangler pages dev` on a
// throw-away local database and talks to it over HTTP, using the same sync
// code the browser uses. Skipped when wrangler or wrangler.toml is missing. ~10 s.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flatten, track, outgoing, settle, newMeta, stateFromRecords } from '../site/js/sync.js';
import { defaultState, normalize } from '../site/js/store.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' };
let hasWrangler = true;
try {
  execFileSync('wrangler', ['--version'], { stdio: 'ignore', env });
} catch {
  hasWrangler = false;
}
const hasConfig = existsSync(join(root, 'wrangler.toml'));
const opts = { skip: !hasWrangler ? 'wrangler is not installed' : !hasConfig ? 'no wrangler.toml (copy wrangler.toml.example)' : false };
const INVITE = 'Test-Invite-Code';
const PASSWORD = 'correct-horse-battery';

let base = '';
let server = null;
let dir = '';

const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

before(async () => {
  if (opts.skip) return;
  dir = mkdtempSync(join(tmpdir(), 'gear-api-'));
  execFileSync('wrangler', ['d1', 'migrations', 'apply', 'gear-predictor', '--local', '--persist-to', dir], { cwd: root, env, stdio: 'ignore' });
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn('wrangler', ['pages', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', dir, '--binding', `INVITE_CODE=${INVITE}`, '--binding', 'SIGNUP=invite'], { cwd: root, env, stdio: 'ignore', detached: true });
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`${base}/api/me`)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('the local server did not start');
});

after(() => {
  if (server) {
    try {
      process.kill(-server.pid);
    } catch {
      /* already gone */
    }
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// One browser: remembers its cookie like a browser would.
function browser() {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie()[0];
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null), set, code: undefined };
  };
  call.cookie = () => cookie;
  return call;
}

const signUp = async (call, email) => call('POST', '/api/signup', { email, password: PASSWORD, invite: INVITE });
const code = (r) => r.data?.error?.code;

// One device: the app's state plus the sync bookkeeping, talking through a browser.
function device(call) {
  const d = { state: null, meta: newMeta(), flat: new Map(), clock: Date.now() };
  d.sync = async () => {
    for (let i = 0; i < 20; i++) {
      const { changes, sent } = outgoing(d.meta, d.flat);
      const r = await call('POST', '/api/sync', { since: d.meta.cursor, changes });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      settle(d.meta, d.state, r.data, sent);
      d.flat = flatten(d.state);
      d.last = r.data;
      if (!changes.length || !Object.keys(d.meta.dirty).length) return r.data;
    }
    throw new Error('sync did not finish');
  };
  // first visit: what main.js and store.begin() do
  d.start = async () => {
    const r = await call('POST', '/api/sync', { since: 0, changes: [] });
    assert.equal(r.status, 200);
    if (r.data.rev === 0 && !r.data.records.length) {
      d.state = defaultState();
      d.flat = track(d.meta, new Map(), d.state, d.clock).flat;
    } else {
      const built = stateFromRecords(r.data.records);
      d.state = normalize(built.state);
      d.meta = { ...built.meta, cursor: r.data.rev };
      d.flat = flatten(d.state);
    }
    return r.data;
  };
  d.change = (fn, at = (d.clock += 1000)) => { fn(d.state); d.flat = track(d.meta, d.flat, d.state, at).flat; };
  return d;
}

const entry = (id, notes) => ({ id, activity: 'run', start: 1, gear: ['top-ls'], weather: { tempF: 41 }, comfort: { overall: 0, zones: {} }, notes });

test('creating an account needs the invitation code, a real email and a decent password', opts, async () => {
  const call = browser();
  assert.deepEqual((await call('GET', '/api/me')).data, { user: null, signup: 'invite' });
  assert.equal(code(await call('POST', '/api/signup', { email: 'ann@example.test', password: PASSWORD })), 'invite');
  assert.equal(code(await call('POST', '/api/signup', { email: 'ann@example.test', password: PASSWORD, invite: 'wrong' })), 'invite');
  assert.equal(code(await call('POST', '/api/signup', { email: 'ann@example.test', password: 'short', invite: INVITE })), 'password');
  assert.equal(code(await call('POST', '/api/signup', { email: 'not-an-email', password: PASSWORD, invite: INVITE })), 'email');
  assert.equal(call.cookie(), '', 'no session from failed attempts');

  const ok = await call('POST', '/api/signup', { email: ' Ann@Example.test ', password: PASSWORD, invite: INVITE.toLowerCase() });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.user.email, 'ann@example.test');
  assert.match(ok.set, /^__Host-gp=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=5184000; HttpOnly; Secure; SameSite=Strict$/);
  assert.deepEqual((await call('GET', '/api/me')).data.user, ok.data.user);

  const again = await browser()('POST', '/api/signup', { email: 'ANN@example.test', password: PASSWORD, invite: INVITE });
  assert.equal(again.status, 409);
  assert.equal(code(again), 'taken');
});

test('signing in: wrong password and unknown email get the same answer; signing out ends the session', opts, async () => {
  const call = browser();
  const wrong = await call('POST', '/api/login', { email: 'ann@example.test', password: 'not-the-password' });
  const nobody = await call('POST', '/api/login', { email: 'nobody@example.test', password: PASSWORD });
  assert.equal(wrong.status, 401);
  assert.deepEqual(wrong.data, nobody.data);
  const ok = await call('POST', '/api/login', { email: 'Ann@example.test', password: PASSWORD });
  assert.equal(ok.status, 200);
  const session = call.cookie();
  assert.equal((await call('POST', '/api/sync', { since: 0 })).status, 200);
  const out = await call('POST', '/api/logout');
  assert.match(out.set, /^__Host-gp=; Path=\/; Max-Age=0;/);
  const stale = await fetch(`${base}/api/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: session }, body: '{"since":0}' });
  assert.equal(stale.status, 401, 'the old cookie is worthless after signing out');
});

test('the API refuses strangers, other sites and things that are not JSON', opts, async () => {
  const call = browser();
  assert.equal(code(await call('POST', '/api/sync', { since: 0 })), 'signed-out');
  assert.equal(code(await call('POST', '/api/password', { current: 'x', password: PASSWORD })), 'signed-out');
  assert.equal(code(await call('POST', '/api/account/delete', { password: PASSWORD })), 'signed-out');
  await call('POST', '/api/login', { email: 'ann@example.test', password: PASSWORD });
  assert.equal(code(await call('POST', '/api/sync', { since: 0 }, { Origin: 'https://evil.example' })), 'origin');
  assert.equal(code(await call('POST', '/api/sync', { since: 0 }, { 'Sec-Fetch-Site': 'cross-site' })), 'origin');
  assert.equal((await call('POST', '/api/sync', { since: 0 }, { Origin: base, 'Sec-Fetch-Site': 'same-origin' })).status, 200);
  assert.equal(code(await call('POST', '/api/sync', '{"since":0}', { 'Content-Type': 'text/plain' })), 'type');
  assert.equal(code(await call('POST', '/api/sync', '{not json')), 'json');
  assert.equal(code(await call('POST', '/api/sync', '[1,2]')), 'json');
  assert.equal(code(await call('POST', '/api/sync', { since: 0, changes: 'x' })), 'changes');
  assert.equal(code(await call('POST', '/api/sync', `{"pad":"${'x'.repeat(2_100_000)}"}`)), 'size');
  assert.equal((await call('GET', '/api/sync')).status, 404);
  assert.equal((await call('GET', '/api/nothing-here')).status, 404);
  const res = await fetch(`${base}/api/me`);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('two devices on one account end up with the same data', opts, async () => {
  const phoneCall = browser();
  const laptopCall = browser();
  await phoneCall('POST', '/api/login', { email: 'ann@example.test', password: PASSWORD });
  await laptopCall('POST', '/api/login', { email: 'ann@example.test', password: PASSWORD });

  // The phone is first: a new account gets the standard lists, then an outing is logged.
  const phone = device(phoneCall);
  assert.deepEqual(await phone.start(), { rev: 0, records: [], refused: [] });
  phone.change((s) => { s.entries.push(entry('ride-1', 'cold hands')); s.settings.runs = 'cold'; });
  await phone.sync();
  assert.deepEqual(phone.meta.dirty, {});

  // The laptop signs in later and finds everything.
  const laptop = device(laptopCall);
  await laptop.start();
  assert.deepEqual(laptop.meta.dirty, {}, 'an existing account is taken as it is');
  assert.deepEqual(laptop.state.entries.map((e) => e.notes), ['cold hands']);
  assert.equal(laptop.state.settings.runs, 'cold');
  assert.deepEqual(laptop.state.gear.map((g) => g.id).sort(), defaultState().gear.map((g) => g.id).sort());
  assert.deepEqual(laptop.state.activities.length, 4);

  // Both edit the same outing; the laptop's edit is the later one.
  phone.change((s) => { s.entries[0].notes = 'phone edit'; }, phone.clock + 1000);
  laptop.change((s) => { s.entries[0].notes = 'laptop edit'; s.entries.push(entry('ride-2', 'second')); }, phone.clock + 5000);
  await laptop.sync();
  await phone.sync(); // its older edit loses and it takes the laptop's version
  assert.equal(phone.state.entries.find((e) => e.id === 'ride-1').notes, 'laptop edit');
  assert.deepEqual(phone.state.entries.map((e) => e.id).sort(), ['ride-1', 'ride-2']);
  assert.deepEqual(phone.meta.dirty, {});
  await laptop.sync();
  assert.equal(laptop.state.entries.find((e) => e.id === 'ride-1').notes, 'laptop edit');
  assert.deepEqual(laptop.last.records, [], 'nothing new for the laptop');

  // The phone's next edit wins although its clock is behind the laptop's.
  phone.change((s) => { s.entries.find((e) => e.id === 'ride-1').notes = 'phone again'; }, phone.clock + 1);
  await phone.sync();
  await laptop.sync();
  assert.equal(laptop.state.entries.find((e) => e.id === 'ride-1').notes, 'phone again');

  // Deleting on one device removes it on the other; so does removing a gear item.
  laptop.change((s) => { s.entries = s.entries.filter((e) => e.id !== 'ride-2'); s.gear = s.gear.filter((g) => g.id !== 'vest'); s.plan = { activity: 'run', startMs: 5, durationMin: 60, effort: 0, gear: [] }; });
  await laptop.sync();
  await phone.sync();
  assert.deepEqual(phone.state.entries.map((e) => e.id), ['ride-1']);
  assert.ok(!phone.state.gear.some((g) => g.id === 'vest'));
  assert.equal(phone.state.plan.startMs, 5);
  assert.deepEqual(flatten(normalize(phone.state)), flatten(normalize(laptop.state)));

  // A third device starting from scratch gets the same picture, without the deleted things.
  const tabletCall = browser();
  await tabletCall('POST', '/api/login', { email: 'ann@example.test', password: PASSWORD });
  const tablet = device(tabletCall);
  const first = await tablet.start();
  assert.ok(first.records.some((r) => r.kind === 'entry' && r.id === 'ride-2' && r.deleted && r.body === null), 'deletions travel as tombstones');
  assert.deepEqual([...flatten(tablet.state).keys()].sort(), [...flatten(phone.state).keys()].sort());

  // Sending the same upload twice (a lost answer, then a retry) changes nothing for others.
  phone.change((s) => { s.entries[0].notes = 'retry me'; });
  const { changes } = outgoing(phone.meta, phone.flat);
  const one = await phoneCall('POST', '/api/sync', { since: phone.meta.cursor, changes });
  const two = await phoneCall('POST', '/api/sync', { since: phone.meta.cursor, changes });
  assert.equal(one.status, 200);
  assert.deepEqual(two.data.records.map((r) => [r.id, r.body.notes]), [['ride-1', 'retry me']], 'the retry is answered with what is stored');
  const seen = await laptop.sync();
  assert.deepEqual(seen.records.map((r) => r.body.notes), ['retry me']);
});

test('a big upload goes through in pieces and comes back complete', opts, async () => {
  const call = browser();
  await call('POST', '/api/login', { email: 'ann@example.test', password: PASSWORD });
  const d = device(call);
  await d.start();
  d.change((s) => { for (let i = 0; i < 450; i++) s.entries.push(entry(`bulk-${i}`, `imported row ${i} ${'n'.repeat(200)}`)); });
  await d.sync();
  assert.deepEqual(d.meta.dirty, {});
  const other = device(call);
  await other.start();
  assert.equal(other.state.entries.filter((e) => e.id.startsWith('bulk-')).length, 450);
  assert.equal(other.state.entries.find((e) => e.id === 'bulk-449').notes.length, 217);
});

test('records the server will not store are named; the rest of the upload is kept', opts, async () => {
  const call = browser();
  await call('POST', '/api/login', { email: 'ann@example.test', password: PASSWORD });
  const r = await call('POST', '/api/sync', { since: 0, changes: [
    { kind: 'entry', id: 'fine', updatedAt: 10, body: { id: 'fine' } },
    { kind: 'entry', id: 'too big', updatedAt: 10, body: {} },
    { kind: 'entry', id: 'huge', updatedAt: 10, body: { notes: 'x'.repeat(40_000) } },
    { kind: 'settings', id: 'main', updatedAt: Date.now() + 9e9, body: { runs: 'hot' } },
  ] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.refused, [{ kind: 'entry', id: 'too big', reason: 'bad id' }, { kind: 'entry', id: 'huge', reason: 'too large' }]);
  const all = (await call('POST', '/api/sync', { since: 0 })).data.records;
  assert.ok(all.some((x) => x.id === 'fine'));
  const settings = all.find((x) => x.kind === 'settings');
  assert.equal(settings.body.runs, 'hot');
  assert.ok(settings.updatedAt < Date.now() + 10 * 60e3, 'a clock far in the future is pulled back to now');
});

test('one account cannot see or touch another', opts, async () => {
  const bob = browser();
  assert.equal((await signUp(bob, 'bob@example.test')).status, 201);
  assert.deepEqual((await bob('POST', '/api/sync', { since: 0 })).data, { rev: 0, records: [], refused: [] });
  await bob('POST', '/api/sync', { since: 0, changes: [{ kind: 'entry', id: 'ride-1', updatedAt: 9e12, body: { id: 'ride-1', notes: "bob's" } }] });
  const ann = browser();
  await ann('POST', '/api/login', { email: 'ann@example.test', password: PASSWORD });
  const hers = (await ann('POST', '/api/sync', { since: 0 })).data.records.find((r) => r.id === 'ride-1');
  assert.equal(hers.body.notes, 'retry me', 'same record id, different account');
});

test('changing the password signs every other browser out', opts, async () => {
  const here = browser();
  const there = browser();
  await signUp(here, 'cara@example.test');
  await there('POST', '/api/login', { email: 'cara@example.test', password: PASSWORD });
  assert.equal(code(await here('POST', '/api/password', { current: 'wrong-password', password: 'a-new-password-1' })), 'wrong');
  assert.equal(code(await here('POST', '/api/password', { current: PASSWORD, password: 'short' })), 'password');
  assert.equal((await here('POST', '/api/password', { current: PASSWORD, password: 'a-new-password-1' })).status, 200);
  assert.equal((await here('POST', '/api/sync', { since: 0 })).status, 200, 'this browser stays signed in');
  assert.equal((await there('POST', '/api/sync', { since: 0 })).status, 401);
  assert.equal((await there('POST', '/api/login', { email: 'cara@example.test', password: PASSWORD })).status, 401);
  assert.equal((await there('POST', '/api/login', { email: 'cara@example.test', password: 'a-new-password-1' })).status, 200);
});

test('a reset link sets a new password once, and signs other browsers out', opts, async () => {
  const old = browser();
  await old('POST', '/api/login', { email: 'cara@example.test', password: 'a-new-password-1' });
  const admin = (args) => execFileSync('node', ['tools/admin.mjs', ...args, '--local', '--persist-to', dir, '--site', 'https://gear.example'], { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.throws(() => admin(['reset-link', 'nobody@example.test']), /no account/);
  const out = admin(['reset-link', 'Cara@Example.test']);
  const token = /https:\/\/gear\.example\/#reset=([A-Za-z0-9_-]{43})\s*$/.exec(out)?.[1];
  assert.ok(token, out);
  assert.match(admin(['users']), /cara@example\.test/);

  const call = browser();
  assert.equal(code(await call('POST', '/api/reset', { token: 'x'.repeat(43), password: 'brand-new-password' })), 'link');
  assert.equal(code(await call('POST', '/api/reset', { token, password: 'short' })), 'password', 'a bad password does not use the link up');
  const done = await call('POST', '/api/reset', { token, password: 'brand-new-password' });
  assert.equal(done.status, 200);
  assert.equal(done.data.user.email, 'cara@example.test');
  assert.equal((await call('POST', '/api/sync', { since: 0 })).status, 200, 'signed in straight away');
  assert.equal((await old('POST', '/api/sync', { since: 0 })).status, 401);
  assert.equal(code(await browser()('POST', '/api/reset', { token, password: 'another-password-1' })), 'link', 'works once');
  assert.equal((await browser()('POST', '/api/login', { email: 'cara@example.test', password: 'brand-new-password' })).status, 200);
});

test('deleting an account removes everything in it', opts, async () => {
  const call = browser();
  await signUp(call, 'dave@example.test');
  await call('POST', '/api/sync', { since: 0, changes: [{ kind: 'entry', id: 'x', updatedAt: 5, body: { id: 'x' } }] });
  assert.equal(code(await call('POST', '/api/account/delete', { password: 'not-the-password' })), 'wrong');
  const gone = await call('POST', '/api/account/delete', { password: PASSWORD });
  assert.equal(gone.status, 200);
  assert.match(gone.set, /Max-Age=0/);
  assert.equal((await browser()('POST', '/api/login', { email: 'dave@example.test', password: PASSWORD })).status, 401);
  const reborn = browser();
  assert.equal((await signUp(reborn, 'dave@example.test')).status, 201, 'the address is free again');
  assert.deepEqual((await reborn('POST', '/api/sync', { since: 0 })).data, { rev: 0, records: [], refused: [] }, 'and starts empty');
});

test('an account cannot upload without end', opts, async () => {
  const call = browser();
  assert.equal((await signUp(call, 'flood@example.test')).status, 201);
  const big = (n) => Array.from({ length: 100 }, (_, i) => ({ kind: 'entry', id: `f${n}-${i}`, updatedAt: 5, body: { notes: 'x'.repeat(15_000) } }));
  const answers = [];
  for (let n = 0; n < 15; n++) answers.push((await call('POST', '/api/sync', { since: 0, changes: big(n % 2) })).status); // 1.5 MB each
  assert.deepEqual(answers, [...new Array(13).fill(200), 429, 429]);
  assert.equal((await call('POST', '/api/sync', { since: 0 })).status, 200, 'reading still works');
});

test('guessing passwords is slowed down', opts, async () => {
  const call = browser();
  assert.equal((await signUp(browser(), 'erin@example.test')).status, 201);
  const answers = [];
  for (let i = 0; i < 12; i++) answers.push((await call('POST', '/api/login', { email: 'erin@example.test', password: `guess-number-${i}` })).status);
  assert.deepEqual(answers, [...new Array(10).fill(401), 429, 429]);
  const locked = await call('POST', '/api/login', { email: 'erin@example.test', password: PASSWORD });
  assert.equal(locked.status, 429, 'even the right password has to wait');
  assert.match(locked.data.error.message, /Try again in \d+ minutes?\./);
  assert.equal((await browser()('POST', '/api/login', { email: 'ann@example.test', password: PASSWORD })).status, 200, 'other accounts are not affected');
});

// Last on purpose: after this, the test machine's address cannot sign up for an hour.
test('mass sign-ups from one address are slowed down', opts, async () => {
  const answers = [];
  for (let i = 0; i < 12; i++) answers.push((await signUp(browser(), `crowd-${i}@example.test`)).status);
  assert.ok(answers.includes(201) || answers[0] === 429, 'some may still fit under the limit');
  assert.deepEqual(answers.slice(-2), [429, 429]);
  assert.equal(answers.filter((a) => a === 201).length <= 10, true);
  const typo = await browser()('POST', '/api/signup', { email: 'not-an-email', password: PASSWORD, invite: INVITE });
  assert.equal(typo.status, 400, 'a typing mistake is answered as such, not counted');
});
