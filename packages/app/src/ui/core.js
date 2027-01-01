// Shared basics: page elements, money format, element builder, posting data, forms.
const app = document.querySelector('#app'), msg = document.querySelector('#msg');

const rwf = n => 'RWF ' + new Intl.NumberFormat(uiLanguage === 'rw' ? 'rw-RW' : 'en-RW', { maximumFractionDigits: 0 }).format(Number(n));

const ICON_PATHS = {
  dashboard: 'M3 3h8v8H3zM13 3h8v5h-8zM13 10h8v11h-8zM3 13h8v8H3z',
  members: 'M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM20 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  memberAdd: 'M12 5v14M5 12h14M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z',
  memberCard: 'M3 5h18v14H3zM7 10h4M7 14h7M16 10h2M16 14h2',
  phone: 'M5 4h3l2 5-2 1.5a12 12 0 0 0 5.5 5.5L15 14l5 2v3c0 .6-.4 1-1 1C10.7 20 4 13.3 4 5c0-.6.4-1 1-1Z',
  shares: 'M12 3v18M5 8h14M5 16h14M7 5 5 8l2 3M17 13l2 3-2 3',
  memberEdit: 'M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L9 17l-4 1 1-4Z',
  delete: 'M3 6h18M8 6V4h8v2m3 0-1 15H6L5 6m4 4v7m6-7v7',
  invite: 'M15 8a3 3 0 1 0-6 0 3 3 0 0 0 6 0ZM4 20a7 7 0 0 1 14 0M19 8v6m-3-3h6',
  loans: 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7H14a3.5 3.5 0 0 1 0 7H6',
  loanRequest: 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7H14a3.5 3.5 0 0 1 0 7H6M19 3v6m-3-3h6',
  approve: 'm5 12 4 4L19 6',
  reject: 'M18 6 6 18M6 6l12 12',
  review: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  guarantee: 'M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Zm-3-11 2 2 4-4',
  pledge: 'M7 3h10l4 4v14H3V3h4Zm2 0v6h6V3m-6 11h6m-6 4h6',
  repayment: 'M20 7v5h-5M4 17v-5h5M5.6 9a7 7 0 0 1 11.8-2L20 12M4 12l2.6 5a7 7 0 0 0 11.8-2',
  charge: 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7H14a3.5 3.5 0 0 1 0 7H6M19 3v4m-2-2h4',
  deduction: 'M12 3v12m-5-5 5 5 5-5M5 21h14',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-1.7 2.94-.08-.02a1.7 1.7 0 0 0-1.8.6l-.04.07h-3.4l-.04-.07a1.7 1.7 0 0 0-1.8-.6l-.08.02-1.7-2.94.06-.06A1.7 1.7 0 0 0 9.6 15l-.08-.03v-3.4l.08-.03a1.7 1.7 0 0 0-.34-1.88l-.06-.06 1.7-2.94.08.02a1.7 1.7 0 0 0 1.8-.6l.04-.07h3.4l.04.07a1.7 1.7 0 0 0 1.8.6l.08-.02 1.7 2.94-.06.06A1.7 1.7 0 0 0 19.6 12l.08.03v3.4Z',
  groups: 'M3 21h18M5 21V7l8-4v18M19 21V11l-6-4M8 9v.01M8 12v.01M8 15v.01M8 18v.01M16 14v.01M16 17v.01M12 21v-4',
  groupList: 'M3 6h18M3 12h18M3 18h18M7 6h.01M7 12h.01M7 18h.01',
  suspend: 'M8 5v14m8-14v14M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z',
  reactivate: 'M12 8v4l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  subscriptionExpiry: 'M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14H3V6a2 2 0 0 1 2-2Zm3 10h.01M12 14h.01M16 14h.01',
  groupName: 'M4 6h16M4 12h10M4 18h16M17 10l3 2-3 2',
  interestRate: 'M19 5 5 19M7 7h.01M17 17h.01M8 7a1 1 0 1 1-2 0 1 1 0 0 1 2 0Zm12 10a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
  cycleStart: 'M8 2v4m8-4v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14H3V6a2 2 0 0 1 2-2Zm7 7v4l2 1',
  shareValue: 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7H14a3.5 3.5 0 0 1 0 7H6',
  password: 'M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm6 4v3',
  save: 'M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2ZM17 21v-8H7v8M7 3v5h8',
  resetPassword: 'M12 3v4m0 0 3-3m-3 3L9 4m-5 8a8 8 0 1 0 2.3-5.7M12 12v4l3 2',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  check: 'm5 12 4 4L19 6',
  arrow: 'M5 12h14M12 5l7 7-7 7',
  savings: 'M3 7h18v13H3zM3 7l2-4h14l2 4M16 13h2M7 11v5',
  savingsAdd: 'M3 7h18v13H3zM3 7l2-4h14l2 4M16 13h2M7 11v5m8 0h5m-2.5-2.5v5',
  savingsMonthly: 'M3 7h18v13H3zM3 7l2-4h14l2 4M7 12h4m-2-2v4m6-2h4',
  savingsVoid: 'M3 7h18v13H3zM3 7l2-4h14l2 4M9 12l6 6m0-6-6 6',
  savingsHistory: 'M3 12a9 9 0 1 0 2.6-6.4L3 8m0-5v5h5m4-2v6l4 2',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4',
  pending: 'M12 8v4l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  approved: 'm5 12 4 4L19 6',
  rejected: 'M18 6 6 18M6 6l12 12',
  paid: 'M3 7h18v13H3zM3 7l2-4h14l2 4m-10 6 2 2 4-4',
  shareBuy: 'M12 3v18M5 8h14M5 16h14M19 5l2 3-2 3m-14 2-2 3 2 3',
  shareChange: 'M4 7h12m0 0-3-3m3 3-3 3M20 17H8m0 0 3-3m-3 3 3 3',
  penaltyPayment: 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7H14a3.5 3.5 0 0 1 0 7H6m12-5 2 2 3-4',
  lateMember: 'M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM19 8v4m0 4h.01',
  profit: 'M3 17l6-6 4 4 8-9M15 6h6v6',
  late: 'M12 8v4l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
};

const FORM_ICONS = {
  members: 'memberAdd', savings: 'savingsAdd', penaltyPaid: 'penaltyPayment',
  setShares: 'shareChange', moreShares: 'shareBuy', loans: 'loanRequest',
  repay: 'repayment', charge: 'charge', password: 'password', 'reset-password': 'resetPassword',
  cycle: 'cycleStart', shares: 'shareValue', setup: 'save', register: 'save',
  'admin-group': 'save', expense: 'profit',
};

const FIELD_ICONS = {
  setup: { code: 'password', group: 'groupName', rate: 'interestRate', value: 'shareValue', startShares: 'shareBuy', start: 'cycleStart', name: 'memberCard', phone: 'phone', password: 'password' },
  register: { group: 'groupName', name: 'memberCard', phone: 'phone', password: 'password' },
  members: { name: 'memberCard', phone: 'phone', shares: 'shareBuy', password: 'password' },
  savings: { amount: 'savingsAdd' }, penaltyPaid: { amount: 'penaltyPayment' },
  setShares: { shares: 'shareChange' }, moreShares: { shares: 'shareBuy' },
  loans: { amount: 'loanRequest', months: 'loanRequest', g1: 'guarantee', g2: 'guarantee' },
  repay: { amount: 'repayment' }, charge: { amount: 'charge', reason: 'charge' },
  password: { old: 'password', password: 'password' },
  'reset-password': { phone: 'phone', password: 'resetPassword' },
  cycle: { start: 'cycleStart', end: 'cycleStart' }, shares: { value: 'shareValue' },
  expense: { date: 'cycleStart', amount: 'profit', description: 'memberCard' },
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
    const glyph = e.iconName || (/delete|remove|decline|reject|log out|siba|wange/.test(label) ? 'delete'
      : /agree|approve|emeza/.test(label) ? 'approve'
        : /save|register|create|bika|andika/.test(label) ? 'save'
          : /edit|change|set|hindura/.test(label) ? 'memberEdit' : 'arrow');
    e.prepend(icon(glyph));
  }
  return e;
}

const rawText = value => document.createTextNode(String(value ?? ''));

async function post(path, data) {
  clearTimeout(messageTimer);
  msg.textContent = '';
  msg.className = '';
  const r = await fetch('/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const out = await r.json();
  if (!r.ok) { msg.textContent = t(out.error); msg.className = "err"; return false; }
  await load();
  showDone();
  return true;
}

async function put(path, data) {
  clearTimeout(messageTimer);
  msg.textContent = '';
  msg.className = '';
  const r = await fetch('/api/' + path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const out = await r.json();
  if (!r.ok) { msg.textContent = t(out.error); msg.className = 'err'; return null; }
  showDone();
  return out;
}

let messageTimer;
function showDone() {
  msg.replaceChildren(icon('check', 'success-check'), document.createTextNode(t('Done')));
  msg.className = 'success';
  messageTimer = setTimeout(() => {
    msg.replaceChildren();
    msg.className = '';
  }, 3000);
}

function form(path, fields, label, extra = {}) {
  const inputs = fields.map(([name, hint, type = 'text', options = []]) => {
    const fieldIcon = FIELD_ICONS[path]?.[name];
    if (type === 'select') {
      const select = el('select', { name, required: true, ariaLabel: t(hint) },
        el('option', { value: '', textContent: t(hint) }),
        ...options.map(o => el('option', { value: o.id, textContent: o.name })));
      return fieldIcon ? el('span', { className: 'input-with-icon' }, icon(fieldIcon), select) : select;
    }
    const input = el('input', { name, placeholder: t(hint), type, required: true, ariaLabel: t(hint), inputMode: type === 'number' ? 'numeric' : type === 'tel' ? 'tel' : undefined });
    const control = fieldIcon ? el('span', { className: 'input-with-icon' }, icon(fieldIcon), input) : input;
    return type === 'date' ? el('label', { className: 'soft' }, t(hint), control) : control;
  });
  const action = el('button', { iconName: FORM_ICONS[path] }, label);
  return el('form', { onsubmit: e => {
    e.preventDefault();
    post(path, { ...extra, ...Object.fromEntries(new FormData(e.target)) });
  } }, ...inputs, action);
}
