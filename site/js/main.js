// Shell: who is signed in, tabs, routing by #hash, redraw when the data changes.

import { h, clear, put } from './dom.js';
import { store, rememberUser, rememberedUser } from './store.js';
import { app } from './app.js';
import { call } from './api.js';
import { cloud } from './cloud.js';
import * as auth from './views/auth.js';
import * as today from './views/today.js';
import * as log from './views/log.js';
import * as past from './views/history.js';
import * as gear from './views/gear.js';
import * as account from './views/account.js';

const TABS = [
  { id: 'today', label: 'Today', view: today, icon: 'M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6l1.4 1.4m10 10 1.4 1.4M5.6 18.4 7 17m10-10 1.4-1.4M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z' },
  { id: 'log', label: 'Log', view: log, icon: 'M12 5v14M5 12h14' },
  { id: 'history', label: 'History', view: past, icon: 'M4 6h16M4 12h16M4 18h10' },
  { id: 'gear', label: 'Gear', view: gear, icon: 'M4 7h9m4 0h3M4 17h3m4 0h9M15 4.5v5M9 14.5v5' },
  { id: 'account', label: 'Account', view: account, icon: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20a7 7 0 0 1 14 0' },
];

const root = document.getElementById('view');
const nav = document.getElementById('tabs');
let current = 'today';

// 'loading' → 'auth' (nobody signed in) or 'app'; 'failed' when the server
// cannot be reached and this browser holds no copy to show instead.
let phase = 'loading';
let failure = '';

function icon(path) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', path);
  svg.append(p);
  return svg;
}

function drawTabs() {
  clear(nav);
  nav.hidden = phase !== 'app';
  if (phase !== 'app') return;
  put(
    nav,
    TABS.map((t) => {
      const flag = t.id === 'account' && cloud.needsAttention;
      return h(
        'a',
        { href: `#${t.id}`, class: `${t.id === current ? 'on' : ''} ${flag ? 'flag' : ''}`, 'aria-current': t.id === current ? 'page' : null },
        icon(t.icon),
        h('span', null, t.label),
        flag ? h('span', { class: 'sr-only' }, ' (needs a look)') : null,
      );
    }),
  );
}

function renderGate() {
  if (phase === 'auth') return auth.render(root, { onDone: enter });
  if (phase === 'failed') {
    return put(
      root,
      h(
        'div',
        { class: 'gate' },
        h('section', { class: 'card' }, h('h1', { class: 'card-title' }, 'Could not open Gear Predictor'), h('p', { class: 'error' }, failure), h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary', onClick: boot }, 'Try again'))),
      ),
    );
  }
  return put(root, h('p', { class: 'gate muted' }, 'Loading…'));
}

function render() {
  const keepScroll = window.scrollY;
  clear(root);
  if (phase !== 'app') {
    renderGate();
    drawTabs();
    return;
  }
  const tab = TABS.find((t) => t.id === current) || TABS[0];
  try {
    tab.view.render(root);
  } catch (err) {
    console.error(err);
    put(root, h('section', { class: 'card' }, h('p', { class: 'error' }, `Something went wrong drawing this page: ${err.message}`)));
  }
  drawTabs();
  window.scrollTo(0, keepScroll);
}

function show(tab, { top = true } = {}) {
  current = TABS.some((t) => t.id === tab) ? tab : 'today';
  if (location.hash !== `#${current}`) window.history.replaceState(null, '', `#${current}`);
  render();
  if (top) window.scrollTo(0, 0);
}

app.rerender = render;
app.go = (tab, params) => {
  if (tab === 'log' && params) log.open(params);
  show(tab);
};

window.addEventListener('hashchange', () => {
  // A password-reset link opened in a tab that already shows the app: start over with it.
  if (location.hash.startsWith('#reset=')) return location.reload();
  if (phase !== 'app') return;
  const tab = location.hash.slice(1);
  if (tab !== current) show(tab);
});

// Changes made here redraw at once. Changes arriving from another device or
// tab wait until nothing is being typed: a redraw would take the field away.
const typing = () => {
  const el = document.activeElement;
  return !!el && root.contains(el) && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
};
let waiting = false;
store.subscribe((_state, info) => {
  if (phase !== 'app') return;
  if (!info?.remote || !typing()) return render();
  if (waiting) return;
  waiting = true;
  const onBlur = () =>
    setTimeout(() => {
      if (typing()) return;
      root.removeEventListener('focusout', onBlur);
      waiting = false;
      if (phase === 'app') render();
    }, 50);
  root.addEventListener('focusout', onBlur);
});

cloud.subscribe(() => {
  if (phase !== 'app') return;
  if (cloud.status === 'signed-out') {
    // The session ended (it expired, or the password was changed elsewhere).
    // What was not uploaded yet stays in this browser and goes up after signing in.
    auth.setNotice('You have been signed out. Sign in again to carry on.');
    phase = 'auth';
    render();
    window.scrollTo(0, 0);
    return;
  }
  drawTabs();
});

// ---------- signing in ----------

async function enter(user) {
  if (app.user && app.user.id !== user.id) {
    // A different person on a page that still holds the last one's screens: start clean.
    rememberUser(user);
    location.reload();
    return;
  }
  app.user = user;
  rememberUser(user);
  phase = 'loading';
  render();
  if (!store.open(user.id)) {
    try {
      store.begin(await call('POST', '/api/sync', { since: 0, changes: [] }));
    } catch (err) {
      failure = `Your data could not be loaded. ${err.message}`;
      phase = 'failed';
      render();
      return;
    }
  }
  phase = 'app';
  show(location.hash.slice(1) || 'today');
  cloud.start();
}

async function boot() {
  phase = 'loading';
  render();
  const reset = /^#reset=([A-Za-z0-9_-]{20,100})$/.exec(location.hash)?.[1];
  if (reset) {
    window.history.replaceState(null, '', location.pathname); // keep the link out of the address bar and history
    auth.useResetToken(reset);
  }
  let me = null;
  try {
    me = await call('GET', '/api/me');
  } catch (err) {
    failure = err.message;
  }
  app.signup = me?.signup ?? 'closed';
  const known = rememberedUser();
  if (me && reset) {
    phase = 'auth';
  } else if (me?.user) {
    return enter(me.user);
  } else if (!me && known && store.open(known.id)) {
    // Server out of reach: open the copy kept in this browser; saving resumes by itself.
    return enter(known);
  } else if (!me) {
    phase = 'failed';
  } else {
    if (known) {
      // Signed out since the last visit. Keep this browser's copy only if it holds changes that were never uploaded.
      if (store.open(known.id) && store.pending) auth.setNotice('You have been signed out. Sign in again to save the changes still waiting on this device.');
      else {
        store.close();
        rememberUser(null);
      }
    }
    phase = 'auth';
  }
  render();
}

boot();

// Refresh "now" when the page comes back to the front after a while.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (phase === 'app' && current === 'today' && Date.now() - hiddenAt > 5 * 60e3 && !typing()) render();
});
