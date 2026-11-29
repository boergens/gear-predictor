import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, needsRehash, randomToken, sha256, toB64u, fromB64u, ITERATIONS } from '../server/crypto.js';
import { cleanEmail, checkPassword, cleanChanges, HttpError, LIMITS } from '../server/validate.js';
import { signupMode } from '../server/routes.js';

const refuses = (fn, code) => assert.throws(fn, (err) => err instanceof HttpError && err.code === code);

test('passwords: stored as salted PBKDF2, verified, never the same twice', async () => {
  const a = await hashPassword('correct horse battery');
  const b = await hashPassword('correct horse battery');
  assert.match(a, new RegExp(`^pbkdf2-sha256\\$${ITERATIONS}\\$[A-Za-z0-9_-]{22}\\$[A-Za-z0-9_-]{43}$`));
  assert.notEqual(a, b);
  assert.equal(await verifyPassword('correct horse battery', a), true);
  assert.equal(await verifyPassword('correct horse batterx', a), false);
  assert.equal(await verifyPassword('', a), false);
  assert.equal(needsRehash(a), false);
});

test('passwords: older hashes with fewer rounds still verify and are flagged; rubbish never verifies', async () => {
  const old = await hashPassword('correct horse battery', 1000);
  assert.equal(await verifyPassword('correct horse battery', old), true);
  assert.equal(needsRehash(old), true);
  for (const bad of ['', 'plain', 'pbkdf2-sha256$abc$x$y', 'md5$1$AAAA$AAAA', 'pbkdf2-sha256$0$AAAA$AAAA', 'pbkdf2-sha256$1000$!!$??', null, undefined]) {
    assert.equal(await verifyPassword('correct horse battery', bad), false, String(bad));
  }
});

test('passwords: composed and decomposed accents are the same password', async () => {
  const stored = await hashPassword('café-au-lait-1');
  assert.equal(await verifyPassword('café-au-lait-1', stored), true);
});

test('tokens: long, random, URL-safe; hashes are stable', async () => {
  const t = randomToken();
  assert.match(t, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(t, randomToken());
  assert.equal(await sha256('abc'), 'ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0');
  assert.deepEqual([...fromB64u(toB64u(new Uint8Array([0, 255, 62, 63, 1])))], [0, 255, 62, 63, 1]);
});

test('email: trimmed and lower-cased; nonsense refused', () => {
  assert.equal(cleanEmail('  Sam@Example.COM '), 'sam@example.com');
  for (const bad of ['', 'sam', 'sam@', '@example.com', 'sam@example', 'a b@example.com', 42, null, `${'x'.repeat(250)}@example.com`]) refuses(() => cleanEmail(bad), 'email');
});

test('password rules: ten characters or more, not the email address', () => {
  assert.equal(checkPassword('ten chars!'), 'ten chars!');
  refuses(() => checkPassword('nine char'), 'password');
  refuses(() => checkPassword(undefined), 'password');
  refuses(() => checkPassword('x'.repeat(201)), 'password');
  refuses(() => checkPassword('Sam@Example.com', 'sam@example.com'), 'password');
});

test('who may sign up: closed unless set up; "invite" needs a code to be configured', () => {
  assert.equal(signupMode({}), 'closed');
  assert.equal(signupMode({ SIGNUP: 'invite' }), 'closed');
  assert.equal(signupMode({ SIGNUP: 'invite', INVITE_CODE: 'abc' }), 'invite');
  assert.equal(signupMode({ INVITE_CODE: 'abc' }), 'invite');
  assert.equal(signupMode({ SIGNUP: 'open' }), 'open');
  assert.equal(signupMode({ SIGNUP: 'closed', INVITE_CODE: 'abc' }), 'closed');
  assert.equal(signupMode({ SIGNUP: 'whatever', INVITE_CODE: 'abc' }), 'closed');
});

test('uploaded changes: turned into rows; odd records set aside one by one', () => {
  const now = 1_000_000;
  const { rows, refused } = cleanChanges([
    { kind: 'entry', id: 'e1', updatedAt: 500.9, body: { id: 'e1', notes: 'hi' } },
    { kind: 'gear', id: 'g1', updatedAt: 500, deleted: true, body: { ignored: true } },
    { kind: 'settings', id: 'main', updatedAt: now + 9e9, body: { runs: 'cold' } }, // a clock far ahead
    { kind: 'settings', id: 'other', updatedAt: 1, body: {} },
    { kind: 'bogus', id: 'x', updatedAt: 1, body: {} },
    { kind: 'entry', id: 'has space', updatedAt: 1, body: {} },
    { kind: 'entry', id: 'x'.repeat(65), updatedAt: 1, body: {} },
    { kind: 'entry', id: 'e2', updatedAt: 0, body: {} },
    { kind: 'entry', id: 'e3', updatedAt: 1, body: [1, 2] },
    { kind: 'entry', id: 'e4', updatedAt: 1 },
    { kind: 'entry', id: 'e5', updatedAt: 1, body: { notes: 'x'.repeat(LIMITS.bodyChars) } },
  ], now);
  assert.deepEqual(rows, [
    { k: 'entry', i: 'e1', b: '{"id":"e1","notes":"hi"}', u: 500, d: 0 },
    { k: 'gear', i: 'g1', b: null, u: 500, d: 1 },
    { k: 'settings', i: 'main', b: '{"runs":"cold"}', u: now + LIMITS.futureMs, d: 0 },
  ]);
  assert.deepEqual(refused.map((r) => r.reason), ['bad id', 'unknown kind', 'bad id', 'bad id', 'bad time', 'no body', 'no body', 'too large']);
});

test('uploaded changes: the same record twice keeps the later one; a malformed list is refused whole', () => {
  const { rows } = cleanChanges([
    { kind: 'entry', id: 'e1', updatedAt: 9, body: { v: 'late' } },
    { kind: 'entry', id: 'e1', updatedAt: 5, body: { v: 'early' } },
  ], 100);
  assert.deepEqual(rows, [{ k: 'entry', i: 'e1', b: '{"v":"late"}', u: 9, d: 0 }]);
  assert.deepEqual(cleanChanges(undefined, 1), { rows: [], refused: [] });
  refuses(() => cleanChanges('nope', 1), 'changes');
  refuses(() => cleanChanges([null], 1), 'changes');
  refuses(() => cleanChanges(new Array(LIMITS.changes + 1).fill({}), 1), 'changes');
});
