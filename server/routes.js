// The site's API, served under /api by functions/api/[[path]].js.
//
//   GET  /api/me              who is signed in, and whether new accounts are possible
//   POST /api/signup          { email, password, invite }
//   POST /api/login           { email, password }
//   POST /api/logout
//   POST /api/password        { current, password }      (signed in)
//   POST /api/reset           { token, password }        (link from tools/admin.mjs)
//   POST /api/account/delete  { password }               (signed in)
//   POST /api/sync            { since, changes }         (signed in)
//
// Answers are JSON; errors look like { error: { code, message } } and the
// message is written for the person using the site.

import { HttpError, cleanEmail, checkPassword, cleanChanges, LIMITS } from './validate.js';
import { hashPassword, verifyPassword, needsRehash, randomToken, sha256, ITERATIONS } from './crypto.js';

const MIN = 60e3;
const DAY = 24 * 60 * MIN;
const COOKIE = '__Host-gp';
const SESSION_MS = 60 * DAY; // signed in for 60 days after the last visit
const REFRESH_MS = DAY; // how often a visit pushes that date out

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'no-referrer',
};

function reply(data, status = 200, extra = {}) {
  return new Response(typeof data === 'string' ? data : JSON.stringify(data), { status, headers: { ...HEADERS, ...extra } });
}

// ---------- request helpers ----------

async function readJson(request) {
  if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) throw new HttpError(415, 'type', 'Send JSON.');
  const reader = request.body?.getReader();
  const chunks = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LIMITS.requestBytes) throw new HttpError(413, 'size', 'That request is too large.');
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  let value;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new HttpError(400, 'json', 'That is not valid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'json', 'Send a JSON object.');
  return value;
}

// Count one attempt (or `amount` of something) under `key`; refuse when the
// total in the window goes over `max`.
async function hit(env, key, max, windowMs, now, amount = 1) {
  const row = await env.DB.prepare(
    `INSERT INTO attempts (key, count, reset_at) VALUES (?1, ?4, ?2)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN attempts.reset_at <= ?3 THEN ?4 ELSE attempts.count + ?4 END,
       reset_at = CASE WHEN attempts.reset_at <= ?3 THEN ?2 ELSE attempts.reset_at END
     RETURNING count, reset_at`,
  ).bind(key, now + windowMs, now, amount).first();
  if (row.count > max) {
    const minutes = Math.max(1, Math.ceil((row.reset_at - now) / MIN));
    const wait = minutes > 90 ? `${Math.ceil(minutes / 60)} hours` : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
    throw new HttpError(429, 'slow-down', amount === 1 ? `Too many attempts. Try again in ${wait}.` : `Too much was uploaded in one day. Try again in ${wait}.`);
  }
}

export function signupMode(env) {
  const mode = env.SIGNUP || (env.INVITE_CODE ? 'invite' : 'closed');
  if (mode === 'open') return 'open';
  return mode === 'invite' && env.INVITE_CODE ? 'invite' : 'closed';
}

// ---------- sessions ----------

const cookie = (token, maxAgeS) => `${COOKIE}=${token}; Path=/; Max-Age=${maxAgeS}; HttpOnly; Secure; SameSite=Strict`;

async function startSession(env, userId, now) {
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessions (id, user_id, created_at, seen_at, expires_at) VALUES (?1, ?2, ?3, ?3, ?4)').bind(await sha256(token), userId, now, now + SESSION_MS),
    // housekeeping, piggy-backed on the rare sign-in
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?1').bind(now),
    env.DB.prepare('DELETE FROM attempts WHERE reset_at < ?1').bind(now),
    env.DB.prepare('DELETE FROM resets WHERE expires_at < ?1').bind(now),
  ]);
  return cookie(token, SESSION_MS / 1000);
}

function tokenOf(request) {
  const m = /(?:^|;\s*)__Host-gp=([A-Za-z0-9_-]{20,100})(?:;|$)/.exec(request.headers.get('Cookie') || '');
  return m ? m[1] : null;
}

async function currentUser(env, request, now) {
  const token = tokenOf(request);
  if (!token) return null;
  const session = await sha256(token);
  const row = await env.DB.prepare('SELECT s.user_id, s.seen_at, s.expires_at, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?1').bind(session).first();
  if (!row || row.expires_at < now) return null;
  let refresh = null;
  if (now - row.seen_at > REFRESH_MS) {
    await env.DB.prepare('UPDATE sessions SET seen_at = ?2, expires_at = ?3 WHERE id = ?1').bind(session, now, now + SESSION_MS).run();
    refresh = cookie(token, SESSION_MS / 1000);
  }
  return { id: row.user_id, email: row.email, session, refresh };
}

const signedIn = (fn) => async (ctx) => {
  const user = await currentUser(ctx.env, ctx.request, ctx.now);
  if (!user) throw new HttpError(401, 'signed-out', 'Please sign in again.');
  const res = await fn(ctx, user);
  if (user.refresh && !res.headers.has('Set-Cookie')) res.headers.set('Set-Cookie', user.refresh);
  return res;
};

// ---------- accounts ----------

async function me({ env, request, now }) {
  const user = await currentUser(env, request, now);
  return reply({ user: user ? { id: user.id, email: user.email } : null, signup: signupMode(env) }, 200, user?.refresh ? { 'Set-Cookie': user.refresh } : {});
}

async function signup({ env, request, now, ip }) {
  const body = await readJson(request);
  const mode = signupMode(env);
  if (mode === 'closed') throw new HttpError(403, 'closed', 'New accounts cannot be created at the moment.');
  const email = cleanEmail(body.email);
  const password = checkPassword(body.password, email);
  // counts new accounts and guesses at the invitation code, not typing mistakes
  await hit(env, `signup:${ip}`, 10, 60 * MIN, now);
  if (mode === 'invite') {
    const given = typeof body.invite === 'string' ? body.invite.trim().toLowerCase() : '';
    if ((await sha256(given)) !== (await sha256(String(env.INVITE_CODE).trim().toLowerCase()))) throw new HttpError(403, 'invite', 'That invitation code is not right.');
  }
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();
  if (n >= (Number(env.MAX_USERS) || 100)) throw new HttpError(403, 'full', 'No more accounts can be created at the moment.');
  const id = randomToken(12);
  try {
    await env.DB.prepare('INSERT INTO users (id, email, pass, rev, created_at) VALUES (?1, ?2, ?3, 0, ?4)').bind(id, email, await hashPassword(password), now).run();
  } catch (err) {
    if (/UNIQUE/i.test(String(err?.message))) throw new HttpError(409, 'taken', 'There is already an account with that email address. Sign in instead.');
    throw err;
  }
  return reply({ user: { id, email } }, 201, { 'Set-Cookie': await startSession(env, id, now) });
}

// Checked when the email is unknown, so that answer takes as long as a wrong password.
const NOBODY = `pbkdf2-sha256$${ITERATIONS}$${'A'.repeat(22)}$${'A'.repeat(43)}`;

async function login({ env, request, now, ip }) {
  const body = await readJson(request);
  const email = cleanEmail(body.email);
  if (typeof body.password !== 'string' || !body.password || body.password.length > 1000) throw new HttpError(400, 'password', 'Enter your password.');
  await hit(env, `login-ip:${ip}`, 50, 15 * MIN, now);
  await hit(env, `login:${email}`, 10, 15 * MIN, now);
  const user = await env.DB.prepare('SELECT id, email, pass FROM users WHERE email = ?1').bind(email).first();
  const ok = await verifyPassword(body.password, user ? user.pass : NOBODY);
  if (!user || !ok) throw new HttpError(401, 'wrong', 'Email or password is not right.');
  const setCookie = await startSession(env, user.id, now);
  const after = [env.DB.prepare('DELETE FROM attempts WHERE key = ?1').bind(`login:${email}`)];
  if (needsRehash(user.pass)) after.push(env.DB.prepare('UPDATE users SET pass = ?2 WHERE id = ?1').bind(user.id, await hashPassword(body.password)));
  await env.DB.batch(after);
  return reply({ user: { id: user.id, email: user.email } }, 200, { 'Set-Cookie': setCookie });
}

async function logout({ env, request }) {
  const token = tokenOf(request);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE id = ?1').bind(await sha256(token)).run();
  return reply({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
}

async function changePassword({ env, request, now }, user) {
  const body = await readJson(request);
  await hit(env, `password:${user.id}`, 10, 60 * MIN, now);
  const row = await env.DB.prepare('SELECT pass FROM users WHERE id = ?1').bind(user.id).first();
  if (typeof body.current !== 'string' || !(await verifyPassword(body.current.slice(0, 1000), row.pass))) throw new HttpError(403, 'wrong', 'The current password is not right.');
  const password = checkPassword(body.password, user.email);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass = ?2 WHERE id = ?1').bind(user.id, await hashPassword(password)),
    // every other browser has to sign in again
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1 AND id <> ?2').bind(user.id, user.session),
    env.DB.prepare('DELETE FROM resets WHERE user_id = ?1').bind(user.id),
  ]);
  return reply({ ok: true });
}

async function reset({ env, request, now, ip }) {
  const body = await readJson(request);
  await hit(env, `reset:${ip}`, 20, 60 * MIN, now);
  const id = await sha256(typeof body.token === 'string' ? body.token : '');
  const row = await env.DB.prepare('SELECT r.user_id, r.expires_at, u.email FROM resets r JOIN users u ON u.id = r.user_id WHERE r.id = ?1').bind(id).first();
  if (!row || row.expires_at < now) throw new HttpError(403, 'link', 'This link has expired or was already used. Ask for a new one.');
  const password = checkPassword(body.password, row.email); // before the link is used up
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pass = ?2 WHERE id = ?1').bind(row.user_id, await hashPassword(password)),
    env.DB.prepare('DELETE FROM resets WHERE user_id = ?1').bind(row.user_id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(row.user_id),
    env.DB.prepare('DELETE FROM attempts WHERE key = ?1').bind(`login:${row.email}`),
  ]);
  return reply({ user: { id: row.user_id, email: row.email } }, 200, { 'Set-Cookie': await startSession(env, row.user_id, now) });
}

async function deleteAccount({ env, request, now }, user) {
  const body = await readJson(request);
  await hit(env, `password:${user.id}`, 10, 60 * MIN, now);
  const row = await env.DB.prepare('SELECT pass FROM users WHERE id = ?1').bind(user.id).first();
  if (typeof body.password !== 'string' || !(await verifyPassword(body.password.slice(0, 1000), row.pass))) throw new HttpError(403, 'wrong', 'The password is not right.');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM records WHERE user_id = ?1').bind(user.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(user.id),
    env.DB.prepare('DELETE FROM resets WHERE user_id = ?1').bind(user.id),
    env.DB.prepare('DELETE FROM attempts WHERE key IN (?1, ?2, ?3)').bind(`login:${user.email}`, `password:${user.id}`, `upload:${user.id}`),
    env.DB.prepare('DELETE FROM users WHERE id = ?1').bind(user.id),
  ]);
  return reply({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
}

// ---------- data ----------
//
// The browser keeps its own copy of the account's records and calls this to
// exchange changes: it uploads what it changed and gets back what it has not
// seen (everything with rev > since). When two devices changed the same
// record, the later change wins (updated_at, the devices' clocks).
//
// Uploading and reading happen in one transaction, so the `rev` handed back is
// exact: nothing with a lower or equal rev can turn up later.
//
// A pull is not paged. An ordinary account is a few hundred kilobytes; the
// per-account limits keep the worst case within what one request can carry.

const COLS = 'kind, id, body, updated_at, deleted';

async function sync({ env, request, now }, user) {
  const body = await readJson(request);
  const since = Number.isInteger(body.since) && body.since >= 0 ? body.since : 0;
  const { rows, refused } = cleanChanges(body.changes, now);
  const db = env.DB;
  let found;
  let rev;
  if (!rows.length) {
    const res = await db.batch([
      db.prepare(`SELECT ${COLS} FROM records WHERE user_id = ?1 AND rev > ?2`).bind(user.id, since),
      db.prepare('SELECT rev FROM users WHERE id = ?1').bind(user.id),
    ]);
    found = res[0].results;
    rev = res[1].results[0].rev;
  } else {
    // Only uploads that can add records are worth a count (settings and plan cannot).
    if (rows.some((r) => r.k !== 'settings' && r.k !== 'plan')) {
      const { n } = await db.prepare('SELECT COUNT(*) AS n FROM records WHERE user_id = ?1').bind(user.id).first();
      if (n >= LIMITS.records) throw new HttpError(413, 'full', 'This account holds too many records to save more.');
    }
    const payload = JSON.stringify(rows);
    // Sign-up is open to anyone: no account may pour data in without end.
    await hit(env, `upload:${user.id}`, LIMITS.dailyChars, DAY, now, payload.length);
    const res = await db.batch([
      db.prepare('UPDATE users SET rev = rev + 1 WHERE id = ?1').bind(user.id),
      db.prepare(
        `INSERT INTO records (user_id, kind, id, body, updated_at, deleted, rev)
         SELECT ?1, json_extract(value, '$.k'), json_extract(value, '$.i'), json_extract(value, '$.b'),
                json_extract(value, '$.u'), json_extract(value, '$.d'), (SELECT rev FROM users WHERE id = ?1)
         FROM json_each(?2) WHERE true
         ON CONFLICT(user_id, kind, id) DO UPDATE SET
           body = excluded.body, updated_at = excluded.updated_at, deleted = excluded.deleted, rev = excluded.rev
         WHERE excluded.updated_at > records.updated_at`,
      ).bind(user.id, payload),
      // What this browser has not seen: other devices' changes since its last
      // visit, and the stored version of anything it just uploaded that lost
      // to a later change. What was accepted (rev = the new rev) is not echoed.
      db.prepare(
        `SELECT ${COLS} FROM records
         WHERE user_id = ?1 AND rev > ?2 AND rev <> (SELECT rev FROM users WHERE id = ?1)
         UNION ALL
         SELECT r.kind, r.id, r.body, r.updated_at, r.deleted
         FROM json_each(?3) AS j CROSS JOIN records AS r
         WHERE r.user_id = ?1 AND r.kind = json_extract(j.value, '$.k') AND r.id = json_extract(j.value, '$.i') AND r.rev <= ?2`,
      ).bind(user.id, since, JSON.stringify(rows.map((r) => ({ k: r.k, i: r.i })))),
      db.prepare('SELECT rev FROM users WHERE id = ?1').bind(user.id),
    ]);
    found = res[2].results;
    rev = res[3].results[0].rev;
  }
  // Bodies are stored as JSON text, so the answer is put together as text.
  const records = found.map((r) => `{"kind":${JSON.stringify(r.kind)},"id":${JSON.stringify(r.id)},"updatedAt":${r.updated_at},"deleted":${r.deleted ? 'true' : 'false'},"body":${r.deleted || r.body == null ? 'null' : r.body}}`);
  return reply(`{"rev":${rev},"records":[${records.join(',')}],"refused":${JSON.stringify(refused)}}`);
}

// ---------- routing ----------

const ROUTES = {
  'GET /api/me': me,
  'POST /api/signup': signup,
  'POST /api/login': login,
  'POST /api/logout': logout,
  'POST /api/password': signedIn(changePassword),
  'POST /api/reset': reset,
  'POST /api/account/delete': signedIn(deleteAccount),
  'POST /api/sync': signedIn(sync),
};

export async function handle({ request, env }) {
  try {
    const url = new URL(request.url);
    const route = ROUTES[`${request.method} ${url.pathname.replace(/\/+$/, '')}`];
    if (!route) throw new HttpError(404, 'not-found', 'There is nothing at this address.');
    if (!env.DB) throw new HttpError(500, 'setup', 'The database is not connected.');
    if (request.method !== 'GET') {
      // The session cookie is SameSite=Strict; this is the second lock on the same door.
      const origin = request.headers.get('Origin');
      const site = request.headers.get('Sec-Fetch-Site');
      if ((origin && origin !== url.origin) || (site && site !== 'same-origin')) throw new HttpError(403, 'origin', 'Requests from other sites are not accepted.');
    }
    return await route({ request, env, now: Date.now(), ip: request.headers.get('CF-Connecting-IP') || 'local' });
  } catch (err) {
    if (err instanceof HttpError) return reply({ error: { code: err.code, message: err.message } }, err.status);
    console.error(err);
    return reply({ error: { code: 'server', message: 'Something went wrong on the server. Try again in a moment.' } }, 500);
  }
}
