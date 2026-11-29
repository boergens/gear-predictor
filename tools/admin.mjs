#!/usr/bin/env node
// Housekeeping for whoever runs the site. Talks to the D1 database through
// wrangler, so it needs wrangler to be logged in to the Cloudflare account.
//
//   node tools/admin.mjs users
//   node tools/admin.mjs reset-link <email>     a link that lets that person choose a new password
//
// Options: --local             the local test database instead of the live one
//          --persist-to <dir>  where the local database lives (as for wrangler)
//          --site <address>    the site's address, for the link (default: $GEAR_SITE)

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomToken, sha256 } from '../server/crypto.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
const local = args.includes('--local') ? Boolean(args.splice(args.indexOf('--local'), 1)) : false;
const persist = flag('--persist-to');
const site = (flag('--site') || process.env.GEAR_SITE || '').replace(/\/+$/, '');
const [command, ...rest] = args;

function sql(statement) {
  const out = execFileSync(
    'wrangler',
    ['d1', 'execute', 'gear-predictor', local ? '--local' : '--remote', ...(persist ? ['--persist-to', persist] : []), '--json', '--command', statement],
    { cwd: root, encoding: 'utf8', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return JSON.parse(out.slice(out.indexOf('[')))[0];
}

const when = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '-');

if (command === 'users') {
  const { results } = sql(
    `SELECT u.email, u.created_at,
            (SELECT COUNT(*) FROM records r WHERE r.user_id = u.id AND r.kind = 'entry' AND r.deleted = 0) AS outings,
            (SELECT MAX(seen_at) FROM sessions s WHERE s.user_id = u.id) AS seen
     FROM users u ORDER BY u.created_at`,
  );
  console.log(`${results.length} ${results.length === 1 ? 'account' : 'accounts'} (times in UTC)`);
  for (const u of results) console.log(`${u.email.padEnd(36)} joined ${when(u.created_at)}   last sign-in or daily visit ${when(u.seen)}   ${u.outings} outings`);
} else if (command === 'reset-link') {
  const email = String(rest[0] || '').trim().toLowerCase();
  if (!/^[^\s@']+@[^\s@']+\.[^\s@']+$/.test(email)) {
    console.error('Usage: node tools/admin.mjs reset-link <email> [--site https://…]');
    process.exit(2);
  }
  if (!site) {
    console.error('Say where the site lives: --site https://… (or set GEAR_SITE).');
    process.exit(2);
  }
  const token = randomToken();
  const expires = Date.now() + 24 * 3600e3;
  // RETURNING, because wrangler reports the number of changed rows for the live database only
  const done = sql(`INSERT INTO resets (id, user_id, expires_at) SELECT '${await sha256(token)}', id, ${expires} FROM users WHERE email = '${email}' RETURNING user_id`);
  if (!done.results?.length) {
    console.error(`There is no account for ${email}.`);
    process.exit(1);
  }
  console.log(`Send this link to ${email}. It works once, until ${when(expires)} UTC:\n${site}/#reset=${token}`);
} else {
  console.error('Usage: node tools/admin.mjs users | reset-link <email>   [--local] [--site https://…]');
  process.exit(2);
}
