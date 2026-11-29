// Talks to the account on the server: uploads what changed here, fetches what
// changed elsewhere. Runs shortly after every change, when the page comes
// back to the front, and when the connection returns.

import { store } from './store.js';
import { call } from './api.js';

const listeners = new Set();
let timer = null;
let running = null;
let again = false;
let retryMs = 0;
let started = false;

export const cloud = {
  // 'idle' | 'syncing' | 'offline' (will retry) | 'error' (server refused) | 'signed-out'
  status: 'idle',
  error: '',
  lastSync: 0,
  refused: 0, // records the server would not store
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  // One sentence for the person, e.g. on the Account tab.
  describe() {
    const n = store.pending;
    const waiting = `${n} ${n === 1 ? 'change' : 'changes'}`;
    if (this.status === 'signed-out') return 'You have been signed out. Sign in again to keep saving.';
    if (this.status === 'offline') return n ? `No connection. ${waiting} are kept on this device and will be saved to your account when you are back online.` : 'No connection. This is the copy kept on this device.';
    if (this.status === 'error') return `Saving to your account is not working: ${this.error}${n ? ` ${waiting} are kept on this device meanwhile.` : ''}`;
    if (n) return `Saving ${waiting} to your account…`;
    return 'Everything is saved to your account.';
  },
  // True when the tab bar should point at the Account tab.
  get needsAttention() {
    return this.status === 'error' || this.status === 'signed-out' || (this.status === 'offline' && store.pending > 0);
  },
  schedule,
  syncNow,
  start,
};

function set(status, error = '') {
  if (cloud.status === status && cloud.error === error) return;
  cloud.status = status;
  cloud.error = error;
  for (const l of listeners) l();
}

async function exchange() {
  // Several rounds when there is a lot to upload (an imported spreadsheet).
  for (let round = 0; round < 100; round++) {
    const { changes, sent } = store.outgoing();
    const response = await call('POST', '/api/sync', { since: store.meta.cursor, changes });
    cloud.refused += store.settle(response, sent).refused;
    if (!changes.length || !store.pending) return;
  }
}

function syncNow() {
  clearTimeout(timer);
  timer = null;
  if (!store.userId || cloud.status === 'signed-out') return Promise.resolve();
  if (running) {
    again = true; // something changed while a sync was under way
    return running;
  }
  set('syncing');
  running = exchange()
    .then(
      () => {
        retryMs = 0;
        cloud.lastSync = Date.now();
        set('idle');
      },
      (err) => {
        if (err.status === 401) {
          set('signed-out');
          return;
        }
        // No connection, or the server is having a moment: keep trying, less and less often.
        const temporary = err.status === 0 || err.status === 429 || err.status >= 500;
        set(temporary ? 'offline' : 'error', err.message);
        retryMs = Math.min(retryMs ? retryMs * 2 : 5000, temporary ? 5 * 60e3 : 30 * 60e3);
        schedule(retryMs);
      },
    )
    .finally(() => {
      running = null;
      if (again) {
        again = false;
        schedule(300);
      }
    });
  return running;
}

function schedule(ms = 1500) {
  clearTimeout(timer);
  timer = setTimeout(syncNow, ms);
}

function start() {
  if (!started) {
    started = true;
    store.onChange(() => {
      for (const l of listeners) l(); // "Saving 1 change…"
      schedule();
    });
    window.addEventListener('online', () => syncNow());
    document.addEventListener('visibilitychange', () => {
      // Leaving: get pending changes out now. Coming back: see what other devices did.
      if (document.hidden ? store.pending > 0 : Date.now() - cloud.lastSync > 30e3) syncNow();
    });
    // Another tab of this browser saved: show what it wrote.
    window.addEventListener('storage', (e) => {
      if (e.key && e.key === store.storageKey() && e.newValue) store.reload(e.newValue);
    });
  }
  // also the way back in after having been signed out
  cloud.status = 'idle';
  cloud.error = '';
  retryMs = 0;
  syncNow();
}
