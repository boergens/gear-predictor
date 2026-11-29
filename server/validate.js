// Checks on what the browser sends. No database, no network: plain functions.

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const KINDS = ['settings', 'plan', 'activity', 'gear', 'entry'];
const SINGLE = new Set(['settings', 'plan']); // one per account, id "main"
const ID = /^[A-Za-z0-9._-]{1,64}$/;

export const LIMITS = {
  changes: 500, // records in one upload
  bodyChars: 16_000, // one record's JSON
  requestBytes: 2_000_000,
  records: 5_000, // per account, deleted ones included
  dailyChars: 20_000_000, // uploaded per account in 24 hours
  futureMs: 5 * 60e3, // how far ahead of the server a device's clock may claim to be
};

export function cleanEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'email', 'That does not look like an email address.');
  return email;
}

export const PASSWORD_MIN = 10;

export function checkPassword(value, email = '') {
  if (typeof value !== 'string') throw new HttpError(400, 'password', 'Choose a password.');
  const length = [...value].length;
  if (length < PASSWORD_MIN) throw new HttpError(400, 'password', `The password needs at least ${PASSWORD_MIN} characters.`);
  if (length > 200) throw new HttpError(400, 'password', 'The password can be at most 200 characters.');
  if (email && value.trim().toLowerCase() === email) throw new HttpError(400, 'password', 'The password must not be your email address.');
  return value;
}

// The `changes` of a sync request, as rows ready for the database:
// { k: kind, i: id, b: JSON text or null, u: updated at, d: 0|1 }.
// A malformed list is refused as a whole; a single bad record is set aside in
// `refused` so that one oddity cannot block everything else from being saved.
export function cleanChanges(list, now) {
  if (list == null) return { rows: [], refused: [] };
  if (!Array.isArray(list)) throw new HttpError(400, 'changes', 'changes must be a list.');
  if (list.length > LIMITS.changes) throw new HttpError(413, 'changes', `At most ${LIMITS.changes} records per request.`);
  const byKey = new Map();
  const refused = [];
  for (const c of list) {
    if (!c || typeof c !== 'object') throw new HttpError(400, 'changes', 'Every change must be an object.');
    const kind = c.kind;
    const id = c.id;
    const refuse = (reason) => refused.push({ kind: String(kind).slice(0, 20), id: String(id).slice(0, 64), reason });
    if (!KINDS.includes(kind)) { refuse('unknown kind'); continue; }
    if (typeof id !== 'string' || !ID.test(id) || (SINGLE.has(kind) && id !== 'main')) { refuse('bad id'); continue; }
    if (!Number.isFinite(c.updatedAt) || c.updatedAt <= 0) { refuse('bad time'); continue; }
    const u = Math.min(Math.floor(c.updatedAt), now + LIMITS.futureMs);
    let b = null;
    const d = c.deleted === true ? 1 : 0;
    if (!d) {
      if (!c.body || typeof c.body !== 'object' || Array.isArray(c.body)) { refuse('no body'); continue; }
      b = JSON.stringify(c.body);
      if (b.length > LIMITS.bodyChars) { refuse('too large'); continue; }
    }
    const key = `${kind}:${id}`;
    const seen = byKey.get(key);
    if (!seen || u >= seen.u) byKey.set(key, { k: kind, i: id, b, u, d });
  }
  return { rows: [...byKey.values()], refused };
}
