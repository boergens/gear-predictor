# Gear Predictor

A small website that answers "what should I wear for this run or ride?" from the forecast and from
your own log of what you wore before and how it felt.

How much to wear depends on the activity (running is not road biking), on the weather (temperature,
wind, sun, rain) and on what you are used to: 60 °F in October feels colder than 60 °F in April.
Generic charts cannot know the last part, or that you run cold. Your own log can.

## What it does

| | |
|---|---|
| **Today** | Pick an activity and a time. The app looks up the forecast and shows an outfit per body part, plus your closest past outings with what you wore, how it felt and how that day differed. A cheat sheet lists the outfit for 30–70 °F. |
| **Log** | Record an outing afterwards. Activity, time, the weather for that time and place, and the outfit (the one that was recommended, or last time's) are filled in already; tap how it felt, overall or per body part, and save. |
| **History** | Every outing; edit and delete; import an existing spreadsheet by pasting its cells; fill in missing weather from the archive; export CSV; backup and restore. |
| **Gear** | Units, the place for the weather, your gear with a warmth score each, your activities. |
| **Account** | Whether everything is saved, change password, sign out, delete the account. |

People sign in with an email address and a password. Their log is kept on the server and follows
them to every device; the browser keeps a copy, so an open page keeps working with a bad
connection and uploads when it is back.

No build step and no packages: plain JavaScript modules in the browser, Cloudflare Pages Functions
and a D1 database on the server.

## How the recommendation works

Code: `site/js/model.js` (pure functions, tested in `tests/model.test.mjs`).

1. Every gear item has a warmth score (1 ≈ one light layer) and belongs to a slot on a body zone
   (head & neck, hands, upper body, legs, feet). An outfit therefore has a warmth total per zone.
2. A logged outing says: in these conditions I wore this much on each zone and it felt like this.
   That gives an estimate of the warmth each zone needed (worn warmth, minus or plus a step per
   comfort level; a rating for one body part counts fully for that part, the overall rating mostly
   for the upper body).
3. Per activity and zone, a Bayesian linear regression fits needed warmth against coldness, wind,
   sun, rain, acclimation and effort. The prior is a generic guideline (`site/js/defaults.js`,
   `PROFILES`), so with no log the app still answers, and each entry pulls the line towards the
   person. Outings in conditions close to the query then correct the answer locally.
4. The outfit is the combination of gear (one item per slot) whose warmth is closest to the
   prediction, with small preferences: light layers before heavy ones, sleeves before a jacket,
   combinations actually worn before, a rain jacket only in rain.

**The guideline numbers and gear warmth scores are rough estimates** from general cycling and
running practice, not taken from a source. They are the starting point only, and all editable.

## Accounts and where the data lives

- **Accounts.** Email and password. Whether new accounts can be made is set in `wrangler.toml`
  (`SIGNUP`): `invite` (needs the invitation code stored as the secret `INVITE_CODE`), `open`, or
  `closed`. With nothing configured it is closed. `MAX_USERS` (100) caps the number of accounts.
- **Passwords** are stored as salted PBKDF2-SHA256 hashes, 100,000 rounds (`server/crypto.js`). That
  number is what fits the 10 ms of CPU per request of Cloudflare's free Workers plan
  (https://developers.cloudflare.com/workers/platform/limits/, read 2026-11-28); current advice for
  PBKDF2 is several times higher. The round count is stored with each hash, so it can be raised
  later (on the paid plan) and people's hashes upgrade the next time they sign in.
- **Sessions.** A random token in a cookie (`__Host-gp`, HttpOnly, Secure, SameSite=Strict, 60 days
  from the last visit); the database holds only its SHA-256. Changing the password signs every
  other browser out.
- **Forgotten password.** The site cannot send email. `node tools/admin.mjs reset-link <email>
  --site https://…` prints a link that lets that person choose a new password (once, within 24 h);
  send it to them yourself. `node tools/admin.mjs users` lists the accounts.
- **Guessing is slowed down**: 10 sign-in attempts per email and 50 per network address in 15
  minutes, 10 sign-ups per address an hour (`attempts` table).
- **The log** is in Cloudflare D1, one row per outing, gear item and activity plus one each for
  settings and the last plan (`records` table; the server stores the JSON as it is). The browser
  keeps a copy in `localStorage` so pages open at once and an outing can be logged with a bad
  connection; signing out removes that copy.
- **Sync** (`site/js/sync.js`, `server/routes.js`): after a change the browser uploads the records
  that differ and gets back what other devices changed since its last visit. If two devices changed
  the same record, the later change wins. Deleted records stay as empty rows so other devices learn
  of the deletion. A page that is open picks up other devices' changes when it comes back to the
  front.
- **Deleting an account** (Account tab) removes the person's rows from every table.
- Weather comes from [Open-Meteo](https://open-meteo.com/) straight from the browser; only the
  place's coordinates are sent. Their terms (https://open-meteo.com/en/terms, "Non-Commercial Use",
  read 2026-11-28): free for non-commercial use, under 10,000 calls a day, data under CC BY 4.0
  with attribution (the footer link on the Today tab).
- Inside the app all values are °F and mph; display units convert at the edges.

Limits per account, to keep one account from filling the database: 5,000 records, 16,000
characters per record, 500 records per upload, 20 MB uploaded per day (`server/validate.js`).

## Run it locally

Needs [wrangler](https://developers.cloudflare.com/workers/wrangler/) (it brings Cloudflare's
runtime and a local D1 database) and Node 22 or newer.

```sh
cp wrangler.toml.example wrangler.toml
cp .dev.vars.example .dev.vars
node --test "tests/*.test.mjs"                          # 84 tests, about 10 s
wrangler d1 migrations apply gear-predictor --local     # once: creates the local database
wrangler pages dev --port 8931 --ip 127.0.0.1           # http://127.0.0.1:8931
```

- With `SIGNUP = "invite"` (the example's setting) creating an account asks for the invitation
  code in `.dev.vars`. `tools/dev-account.json` holds an email and password to try the local site
  with; they exist nowhere else.
- `tests/api.int.test.mjs` starts its own server on a spare port with a throw-away database. It is
  skipped when wrangler or `wrangler.toml` is missing.
- The local database and wrangler's cache live in `.wrangler/`; deleting that folder resets the
  local site to empty.

## Deploy your own

```sh
wrangler d1 create gear-predictor                 # prints the database id: put it into wrangler.toml
wrangler d1 migrations apply gear-predictor --remote
wrangler pages project create gear-predictor --production-branch main
wrangler pages secret put INVITE_CODE --project-name gear-predictor     # for SIGNUP = "invite"
wrangler pages deploy --project-name gear-predictor --branch main
```

`wrangler.toml` is not in the repository, because it names one particular database. A later change
to the tables goes in a new file in `migrations/`, applied with `--remote` before the deploy.

## Files

```
site/index.html, css/app.css      shell and styling (phone-first, light/dark by system setting)
site/js/defaults.js               activities, zones, slots, gear list, guideline numbers
site/js/model.js                  the recommendation model
site/js/weather.js                Open-Meteo: forecast, archive, place search, acclimation
site/js/importer.js               spreadsheet import (column guessing, free text) and CSV export
site/js/store.js                  the state, its copy in the browser, repair of damaged data
site/js/sync.js                   which records to upload, how to take in the server's answer
site/js/cloud.js, api.js          when to sync, and the calls to /api
site/js/main.js                   start-up: who is signed in, tabs, redraw
site/js/views/*.js                sign-in screens and the five tabs
site/_headers, robots.txt         headers for the pages (CSP, noindex)
functions/api/[[path]].js         hands every /api request to server/routes.js
server/routes.js                  the API: accounts, sessions, sync
server/crypto.js, validate.js     password hashing and tokens; checks on what browsers send
migrations/0001_init.sql          the tables
tools/admin.mjs                   list accounts, make a password-reset link
wrangler.toml.example             Cloudflare settings (copy to wrangler.toml)
.dev.vars.example                 local-only secrets (copy to .dev.vars)
tests/*.test.mjs                  node --test, no dependencies
```

## Known gaps

- **The phone layout has not been looked at on a phone-sized screen.** It is written phone-first,
  but was only seen at desktop width.
- **No email.** So no "email me a reset link" and no check that an address belongs to the person
  signing up; the admin's reset link stands in for the first, nothing for the second.
- **Sign-up tells whether an email address already has an account**, for the same reason.
- **Open sign-up (`SIGNUP = "open"`) has no protection against robots** beyond the limits above.
- **Opening the site with no connection at all does not work** (there is no service worker). A page
  that is already open keeps working offline.
- **Humidity is recorded but not used** by the model.
- **Spreadsheet import guesses.** It reads columns by their headers and shows a preview before
  importing; an unusual sheet may need its columns assigned by hand.
- **No language model.** The prediction is the fitted statistical model described above.

## License

[MIT](LICENSE). Weather data comes from [Open-Meteo](https://open-meteo.com/) under CC BY 4.0 and
is not part of this repository.
