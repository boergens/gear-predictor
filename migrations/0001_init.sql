-- Gear Predictor: accounts and each account's data.
-- Times are milliseconds since 1970 (JavaScript's Date.now()).

CREATE TABLE users (
  id         TEXT PRIMARY KEY,           -- random
  email      TEXT NOT NULL UNIQUE,       -- lower case
  pass       TEXT NOT NULL,              -- pbkdf2-sha256$iterations$salt$hash
  rev        INTEGER NOT NULL DEFAULT 0, -- goes up by one with every accepted upload
  created_at INTEGER NOT NULL
);

-- A signed-in browser. The cookie holds a random token; only its SHA-256 is kept here.
CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  seen_at    INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- One row per outing, gear item, activity, plus one "settings" and one "plan" row.
-- body is the JSON the app keeps; the server does not look inside it.
-- A deleted record stays as a row with deleted = 1 so other devices learn of it.
CREATE TABLE records (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,              -- entry | gear | activity | settings | plan
  id         TEXT NOT NULL,
  body       TEXT,
  updated_at INTEGER NOT NULL,           -- when it was last changed, by the device's clock
  deleted    INTEGER NOT NULL DEFAULT 0,
  rev        INTEGER NOT NULL,           -- users.rev at the upload that wrote this version
  PRIMARY KEY (user_id, kind, id)
);
CREATE INDEX records_rev ON records(user_id, rev);

-- One-time links for setting a new password (made with tools/admin.mjs). SHA-256 of the token.
CREATE TABLE resets (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- Counters that slow down password guessing and mass sign-ups.
CREATE TABLE attempts (
  key      TEXT PRIMARY KEY,
  count    INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
