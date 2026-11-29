// Tiny DOM helpers. Text always goes in as text nodes, never as HTML, so
// imported spreadsheet cells and notes cannot inject markup.

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value' || k === 'checked' || k === 'selected' || k === 'disabled' || k === 'open' || k === 'hidden') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, children);
  return el;
}

function add(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false || c === '') continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

// Like el.append(), but skips null/false (el.append(null) would write "null").
export function put(el, ...children) {
  add(el, children);
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

// A row of toggle buttons. `value` is one id, or an array/Set when `multi`.
export function chips({ options, value, onPick, multi = false, label, small = false, cls = '' }) {
  const on = (id) => (multi ? (value instanceof Set ? value.has(id) : value.includes(id)) : value === id);
  return h(
    'div',
    { class: `chips ${small ? 'chips-small' : ''} ${cls}`, role: 'group', 'aria-label': label },
    options.map((o) =>
      h(
        'button',
        {
          type: 'button',
          class: `chip ${on(o.id) ? 'on' : ''} ${o.cls || ''}`,
          'aria-pressed': on(o.id) ? 'true' : 'false',
          title: o.title,
          onClick: () => onPick(o.id),
        },
        o.label,
      ),
    ),
  );
}

export function field(label, control, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control, hint ? h('span', { class: 'hint' }, hint) : null);
}

export function select(options, value, onChange, props = {}) {
  return h(
    'select',
    { ...props, onChange: (e) => onChange(e.target.value) },
    options.map((o) => h('option', { value: o.id, selected: String(o.id) === String(value) }, o.label)),
  );
}

export function download(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function toast(message, { action, onAction, ms = action ? 10000 : 5000 } = {}) {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = h('div', { class: 'toast' }, h('span', null, message));
  if (action) {
    el.append(
      h('button', { type: 'button', class: 'link', onClick: () => { el.remove(); onAction(); } }, action),
    );
  }
  box.append(el);
  setTimeout(() => el.remove(), ms);
}
