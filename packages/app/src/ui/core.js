// Shared basics: page elements, money format, element builder, posting data, forms.
const app = document.querySelector('#app'), msg = document.querySelector('#msg');

const rwf = n => 'RWF ' + new Intl.NumberFormat(uiLanguage === 'rw' ? 'rw-RW' : 'en-RW', { maximumFractionDigits: 0 }).format(Number(n));

const ICON_PATHS = {
  dashboard: 'M3 3h8v8H3zM13 3h8v5h-8zM13 10h8v11h-8zM3 13h8v8H3z',
  members: 'M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  loans: 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7H14a3.5 3.5 0 0 1 0 7H6',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.7 2.94-.08-.02a1.7 1.7 0 0 0-1.8.6l-.04.07h-3.4l-.04-.07a1.7 1.7 0 0 0-1.8-.6l-.08.02-1.7-2.94.06-.06A1.7 1.7 0 0 0 9.6 15l-.08-.03v-3.4l.08-.03a1.7 1.7 0 0 0-.34-1.88l-.06-.06 1.7-2.94.08.02a1.7 1.7 0 0 0 1.8-.6l.04-.07h3.4l.04.07a1.7 1.7 0 0 0 1.8.6l.08-.02 1.7 2.94-.06.06A1.7 1.7 0 0 0 19.6 12l.08.03v3.4Z',
  groups: 'M3 21h18M5 21V7l8-4v18M19 21V11l-6-4M8 9v.01M8 12v.01M8 15v.01M8 18v.01M16 14v.01M16 17v.01M12 21v-4',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  check: 'm5 12 4 4L19 6',
  arrow: 'M5 12h14M12 5l7 7-7 7',
  savings: 'M3 7h18v13H3zM3 7l2-4h14l2 4M16 13h2M7 11v5',
  profit: 'M3 17l6-6 4 4 8-9M15 6h6v6',
  late: 'M12 8v4l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
};

function icon(name, extraClass = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `icon ${extraClass}`.trim());
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICON_PATHS[name] || ICON_PATHS.check);
  svg.append(path);
  return svg;
}

function formatDate(value) {
  if (!value) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  const date = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat(uiLanguage === 'rw' ? 'rw-RW' : 'en-GB', {
    year: 'numeric', month: 'short', day: 'numeric',
  }).format(date);
}

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(Boolean).map(kid => typeof kid === 'string' ? t(kid) : kid));
  if (tag === 'button' && !e.querySelector('svg')) {
    const label = e.textContent.toLowerCase();
    const glyph = /delete|remove|decline|reject|log out|siba|wange/.test(label) ? 'late'
      : /agree|save|approve|register|create|bika|emeza|andika/.test(label) ? 'check'
        : /edit|change|set|hindura/.test(label) ? 'settings' : 'arrow';
    e.prepend(icon(glyph));
  }
  return e;
}

const rawText = value => document.createTextNode(String(value ?? ''));

async function post(path, data) {
  msg.textContent = '';
  const r = await fetch('/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const out = await r.json();
  if (!r.ok) { msg.textContent = t(out.error); msg.className = "err"; return false; }
  await load();
  msg.replaceChildren(icon('check', 'success-check'), document.createTextNode(t('Done'))); msg.className = 'success';
  return true;
}

async function put(path, data) {
  msg.textContent = '';
  const r = await fetch('/api/' + path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const out = await r.json();
  if (!r.ok) { msg.textContent = t(out.error); msg.className = 'err'; return null; }
  msg.replaceChildren(icon('check', 'success-check'), document.createTextNode(t('Done')));
  msg.className = 'success';
  return out;
}

function form(path, fields, label, extra = {}) {
  const inputs = fields.map(([name, hint, type = 'text', options = []]) => {
    if (type === 'select') {
      return el('select', { name, required: true, ariaLabel: t(hint) },
        el('option', { value: '', textContent: t(hint) }),
        ...options.map(o => el('option', { value: o.id, textContent: o.name })));
    }
    const input = el('input', { name, placeholder: t(hint), type, required: true, ariaLabel: t(hint), inputMode: type === 'number' ? 'numeric' : type === 'tel' ? 'tel' : undefined });
    return type === 'date' ? el('label', { className: 'soft' }, t(hint), input) : input;
  });
  const action = el('button', {}, label);
  return el('form', { onsubmit: e => {
    e.preventDefault();
    post(path, { ...extra, ...Object.fromEntries(new FormData(e.target)) });
  } }, ...inputs, action);
}
