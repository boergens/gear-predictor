// Shown while nobody is signed in: sign in, create an account, or choose a
// new password after following a reset link.

import { h, put, field } from '../dom.js';
import { call } from '../api.js';
import { app } from '../app.js';

const ui = { mode: 'signin', email: '', notice: '', token: null };

const TITLE = { signin: 'Sign in', signup: 'Create an account', reset: 'Choose a new password' };
const BUTTON = { signin: 'Sign in', signup: 'Create account', reset: 'Save password and sign in' };

export function setNotice(text) {
  ui.notice = text;
}

// main.js found #reset=… in the address.
export function useResetToken(token) {
  ui.mode = 'reset';
  ui.token = token;
}

function passwordField(label, autocomplete, hint) {
  const isNew = autocomplete === 'new-password';
  const input = h('input', { type: 'password', name: 'password', autocomplete, required: true, minlength: isNew ? '10' : null, maxlength: '200' });
  const toggle = h('button', { type: 'button', class: 'link', 'aria-pressed': 'false', onClick: () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.textContent = show ? 'Hide' : 'Show';
    toggle.setAttribute('aria-pressed', String(show));
  } }, 'Show');
  return field(label, h('span', { class: 'pw' }, input, toggle), hint);
}

export function render(root, { onDone }) {
  const mode = ui.mode;
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const button = h('button', { type: 'submit', class: 'btn primary big' }, BUTTON[mode]);
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'username', required: true, maxlength: '254', value: ui.email, inputmode: 'email', autocapitalize: 'none', spellcheck: 'false' });
  const switchTo = (next) => () => {
    ui.email = email.value.trim();
    ui.mode = next;
    ui.notice = '';
    app.rerender();
  };

  const submit = async (e) => {
    e.preventDefault();
    if (button.disabled) return;
    const form = new FormData(e.target);
    ui.email = String(form.get('email') || '').trim();
    button.disabled = true;
    button.textContent = 'One moment…';
    error.hidden = true;
    try {
      let res;
      if (mode === 'signin') res = await call('POST', '/api/login', { email: ui.email, password: form.get('password') });
      else if (mode === 'signup') res = await call('POST', '/api/signup', { email: ui.email, password: form.get('password'), invite: String(form.get('invite') || '') });
      else res = await call('POST', '/api/reset', { token: ui.token, password: form.get('password') });
      ui.mode = 'signin';
      ui.token = null;
      ui.notice = '';
      onDone(res.user);
    } catch (err) {
      button.disabled = false;
      button.textContent = BUTTON[mode];
      error.textContent = err.message;
      error.hidden = false;
    }
  };

  const fields =
    mode === 'reset'
      ? [passwordField('New password', 'new-password', 'At least 10 characters. A few words in a row work well.')]
      : [
          field('Email', email),
          mode === 'signin'
            ? passwordField('Password', 'current-password')
            : passwordField('Password', 'new-password', 'At least 10 characters. A few words in a row work well.'),
          mode === 'signup' && app.signup === 'invite'
            ? field('Invitation code', h('input', { type: 'text', name: 'invite', required: true, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: '100' }), 'From the person who told you about this site.')
            : null,
        ];

  const below =
    mode === 'signin'
      ? [
          app.signup !== 'closed' ? h('p', null, 'New here? ', h('button', { type: 'button', class: 'link', onClick: switchTo('signup') }, 'Create an account')) : null,
          h(
            'details',
            null,
            h('summary', null, 'Forgot your password?'),
            h('p', { class: 'muted small' }, 'Ask the person who invited you for a link to choose a new one. This site does not send email, so it cannot mail you one itself.'),
          ),
        ]
      : mode === 'signup'
        ? [
            h('p', null, 'Already have an account? ', h('button', { type: 'button', class: 'link', onClick: switchTo('signin') }, 'Sign in')),
            h(
              'details',
              null,
              h('summary', null, 'What is stored about you'),
              h('p', { class: 'muted small' }, 'Your email address, your password in a scrambled form that cannot be read back, and what you enter: outings, gear, settings and the place you get the weather for. It is only used to show it back to you on your devices. The person who runs this site can technically read the database. You can delete your account, with everything in it, at any time on the Account tab.'),
            ),
          ]
        : [h('p', null, h('button', { type: 'button', class: 'link', onClick: switchTo('signin') }, 'Back to sign in'))];

  put(
    root,
    h(
      'div',
      { class: 'gate' },
      h('p', { class: 'lede' }, 'What to wear for a run or ride in today’s weather, learned from your own log of what you wore and how it felt.'),
      h(
        'section',
        { class: 'card' },
        h('h1', { class: 'card-title' }, TITLE[mode]),
        ui.notice ? h('p', { class: 'note' }, ui.notice) : null,
        h('form', { onSubmit: submit }, fields, error, h('div', { class: 'row' }, button)),
      ),
      below,
    ),
  );
}
