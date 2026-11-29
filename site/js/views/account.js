// The Account tab: who is signed in, whether everything is saved, password,
// sign out, delete the account.

import { h, put, field, toast } from '../dom.js';
import { store, rememberUser } from '../store.js';
import { cloud } from '../cloud.js';
import { call } from '../api.js';
import { app } from '../app.js';
import { fmtTime } from '../units.js';

const ui = { confirmSignOut: false, signingOut: false };

// The status line is updated in place: redrawing the tab would empty a
// half-typed password field.
let statusLine = null;
function paintStatus() {
  if (!statusLine) return;
  const bad = cloud.status === 'error' || cloud.status === 'signed-out';
  statusLine.className = bad ? 'error' : cloud.status === 'offline' ? 'note' : 'muted';
  statusLine.textContent = `${cloud.describe()}${cloud.status === 'idle' && !store.pending && cloud.lastSync ? ` Last checked ${fmtTime(cloud.lastSync)}.` : ''}`;
}
cloud.subscribe(() => {
  if (!statusLine?.isConnected) return;
  if (ui.confirmSignOut && !store.pending) {
    // what the warning was about has been saved after all
    ui.confirmSignOut = false;
    app.rerender();
  } else paintStatus();
});

function leave() {
  store.close();
  rememberUser(null);
  window.history.replaceState(null, '', location.pathname);
  location.reload();
}

async function signOut(force) {
  if (ui.signingOut) return;
  ui.signingOut = true;
  try {
    await cloud.syncNow(); // get everything into the account first
    if (store.pending && !force) {
      ui.confirmSignOut = true;
      return;
    }
    await call('POST', '/api/logout');
    leave();
  } catch (err) {
    toast(err.status === 0 ? 'Signing out needs a connection. You are still signed in.' : err.message);
  } finally {
    ui.signingOut = false;
    app.rerender();
  }
}

function accountCard() {
  statusLine = h('p', { role: 'status' });
  const n = store.pending;
  const card = h(
    'section',
    { class: 'card' },
    h('h2', { class: 'card-title' }, 'Your account'),
    h('p', null, 'Signed in as ', h('strong', null, app.user.email), '.'),
    statusLine,
    cloud.refused ? h('p', { class: 'note' }, `${cloud.refused} ${cloud.refused === 1 ? 'item was' : 'items were'} too large or malformed to save to your account and ${cloud.refused === 1 ? 'is' : 'are'} kept on this device only.`) : null,
    ui.confirmSignOut
      ? [
          h('p', { class: 'error' }, `${n} ${n === 1 ? 'change has' : 'changes have'} not reached your account yet. Signing out now removes ${n === 1 ? 'it' : 'them'} from this device, so ${n === 1 ? 'it' : 'they'} would be lost.`),
          h(
            'div',
            { class: 'row' },
            h('button', { type: 'button', class: 'btn primary', onClick: () => { ui.confirmSignOut = false; app.rerender(); } }, 'Stay signed in'),
            h('button', { type: 'button', class: 'btn danger', onClick: () => signOut(true) }, 'Sign out anyway'),
          ),
        ]
      : h(
          'div',
          { class: 'row' },
          h('button', { type: 'button', class: 'btn', onClick: () => cloud.syncNow() }, 'Check now'),
          h('button', { type: 'button', class: 'btn ghost', onClick: () => signOut(false) }, 'Sign out'),
        ),
  );
  paintStatus();
  return card;
}

// A small form whose fields are read on submit; errors appear in place.
function passwordForm({ fields, label, busyLabel, cls, send, done }) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const button = h('button', { type: 'submit', class: cls }, label);
  const submit = async (e) => {
    e.preventDefault();
    if (button.disabled) return;
    const form = new FormData(e.target);
    button.disabled = true;
    button.textContent = busyLabel;
    error.hidden = true;
    try {
      await send(form);
      done(e.target);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    }
    button.disabled = false;
    button.textContent = label;
  };
  return h('form', { onSubmit: submit }, fields, error, h('div', { class: 'row' }, button));
}

const pw = (name, autocomplete, extra = {}) => h('input', { type: 'password', name, autocomplete, required: true, maxlength: '200', ...extra });

function passwordCard() {
  return h(
    'details',
    { class: 'card' },
    h('summary', null, 'Change password'),
    passwordForm({
      fields: [
        // lets password managers file the new password under the right account
        h('input', { type: 'text', name: 'username', autocomplete: 'username', value: app.user.email, hidden: true, readonly: true }),
        field('Current password', pw('current', 'current-password')),
        field('New password', pw('password', 'new-password', { minlength: '10' }), 'At least 10 characters.'),
      ],
      label: 'Change password',
      busyLabel: 'One moment…',
      cls: 'btn primary',
      send: (form) => call('POST', '/api/password', { current: form.get('current'), password: form.get('password') }),
      done: (formEl) => {
        formEl.reset();
        toast('Password changed. Other devices have to sign in again.');
      },
    }),
  );
}

function storedCard() {
  return h(
    'details',
    { class: 'card' },
    h('summary', null, 'What is stored, and where'),
    h('p', null, 'In your account: your email address, your password in a scrambled form that cannot be read back, and what you enter here: outings, gear, activities, settings, and the place you get the weather for.'),
    h('p', null, 'On this device: a copy of the same, so the app opens at once and you can log an outing with a bad connection. Signing out removes it.'),
    h('p', null, 'Weather comes from Open-Meteo; your browser sends it the coordinates of your place and nothing else. The person who runs this site can technically read the database. Nothing is shared or used for anything but showing your data back to you.'),
    h('p', null, 'To take your data with you, use Export CSV or Backup on the History tab.'),
  );
}

function deleteCard() {
  return h(
    'details',
    { class: 'card' },
    h('summary', { class: 'danger-text' }, 'Delete account'),
    h('p', null, 'This removes your account and everything in it: every outing, your gear list and settings, on all your devices. It cannot be undone. Make a backup on the History tab first if you might want the data later.'),
    passwordForm({
      fields: [field('Your password, to confirm', pw('password', 'current-password'))],
      label: 'Delete my account and all its data',
      busyLabel: 'Deleting…',
      cls: 'btn danger',
      send: (form) => call('POST', '/api/account/delete', { password: form.get('password') }),
      done: leave,
    }),
  );
}

export function render(root) {
  put(root, h('h1', { class: 'page-title' }, 'Account'), accountCard(), passwordCard(), storedCard(), deleteCard());
}
