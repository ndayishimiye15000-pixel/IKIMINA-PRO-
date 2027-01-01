// Menu, page switching, login and first setup.
let S = null;
let registering = false;
const side = document.querySelector('#side'), menu = document.querySelector('#menu');
const topActions = document.querySelector('#top-actions');
const savedView = localStorage.getItem('ikimina-view');
if (savedView === 'phone' || savedView === 'desktop') document.body.classList.add(`${savedView}-view`);
const savedTheme = localStorage.getItem('ikimina-theme');
document.documentElement.dataset.theme = savedTheme === 'light' || savedTheme === 'dark'
  ? savedTheme
  : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
const PAGES = [
  { id: 'dashboard', label: () => t('Dashboard'), icon: 'dashboard', render: pageDashboard },
  { id: 'members', label: u => t(u.role === 'member' ? 'My savings' : 'Members'), icon: 'members', render: pageMembers },
  { id: 'loans', label: () => t('Loans'), icon: 'loans', render: pageLoans },
  { id: 'settings', label: () => t('Settings'), icon: 'settings', render: pageSettings },
  { id: 'admin', label: () => t('Groups'), icon: 'groups', render: pageAdmin },
];
const here = () => (location.hash || '#dashboard').slice(1);
menu.hidden = true;
window.onhashchange = () => { if (S && S.user) draw(); };

function profileMenu(user) {
  const desktopView = document.body.classList.contains('desktop-view');
  const phoneView = document.body.classList.contains('phone-view')
    || (!desktopView && matchMedia('(max-width: 640px)').matches);
  const darkMode = document.documentElement.dataset.theme === 'dark';
  return el('details', { className: 'profile-menu' },
    el('summary', { ariaLabel: t('Profile menu') },
      el('span', { className: 'profile-avatar' }, user.name.trim().charAt(0).toUpperCase()),
      el('span', { className: 'profile-summary-text' }, el('strong', {}, rawText(user.name)), el('small', {}, t(user.role)))),
    el('div', { className: 'profile-panel' },
      el('p', { className: 'profile-name' }, rawText(user.name)),
      el('p', { className: 'soft' }, t(user.role)),
      el('button', {
        className: 'profile-action',
        onclick: () => {
          const view = phoneView ? 'desktop' : 'phone';
          localStorage.setItem('ikimina-view', view);
          document.body.classList.toggle('phone-view', view === 'phone');
          document.body.classList.toggle('desktop-view', view === 'desktop');
          draw();
        },
      }, t(phoneView ? 'Switch to desktop view' : 'Switch to phone view')),
      el('button', {
        className: 'profile-action',
        onclick: () => {
          document.documentElement.dataset.theme = darkMode ? 'light' : 'dark';
          localStorage.setItem('ikimina-theme', darkMode ? 'light' : 'dark');
          draw();
        },
      }, t(darkMode ? 'Switch to light mode' : 'Switch to dark mode')),
      el('button', { className: 'profile-action profile-logout', iconName: 'logout', onclick: () => post('logout', {}) }, t('Log out'))));
}

function signinIcon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', kind === 'phone'
    ? 'M5 4h3l2 5-2 1.5a12 12 0 0 0 5.5 5.5L15 14l5 2v3c0 .6-.4 1-1 1C10.7 20 4 13.3 4 5c0-.6.4-1 1-1Z'
    : 'M7 10V7a5 5 0 0 1 10 0v3M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm6 4v3');
  svg.append(path);
  return svg;
}

function loginForm() {
  const phone = el('input', {
    name: 'phone', type: 'tel', inputMode: 'tel', required: true, autocomplete: 'tel', placeholder: t('Enter your phone number'),
  });
  const password = el('input', {
    name: 'password', type: 'password', required: true, autocomplete: 'current-password', placeholder: t('Enter your password'),
  });
  const toggle = el('button', { type: 'button', className: 'password-toggle' }, 'Show');
  toggle.setAttribute('aria-label', t('Show password'));
  toggle.setAttribute('aria-pressed', 'false');
  toggle.onclick = () => {
    const reveal = password.type === 'password';
    password.type = reveal ? 'text' : 'password';
    toggle.textContent = t(reveal ? 'Hide' : 'Show');
    toggle.setAttribute('aria-label', t(reveal ? 'Hide password' : 'Show password'));
    toggle.setAttribute('aria-pressed', String(reveal));
  };
  const formEl = el('form', { className: 'signin-form' },
    el('label', { className: 'signin-field' },
      el('span', { className: 'signin-label' }, 'Phone number'),
      el('span', { className: 'signin-control' },
        el('span', { className: 'signin-icon' }, signinIcon('phone')),
        phone)),
    el('label', { className: 'signin-field' },
      el('span', { className: 'signin-label' }, 'Password'),
      el('span', { className: 'signin-control' },
        el('span', { className: 'signin-icon' }, signinIcon('lock')),
        password,
        toggle)),
    el('button', { type: 'submit', className: 'signin-submit' }, 'Log in'));
  formEl.onsubmit = async event => {
    event.preventDefault();
    const submit = formEl.querySelector('button[type="submit"]');
    msg.textContent = '';
    msg.className = '';
    submit.disabled = true;
    submit.replaceChildren(el('span', { className: 'signin-spinner' }), rawText(t('Signing in…')));
    try {
      await post('login', Object.fromEntries(new FormData(formEl)));
    } catch {
      msg.textContent = t('Unable to sign in right now. Check your connection and try again.');
      msg.className = 'err';
    } finally {
      submit.disabled = false;
      submit.replaceChildren(icon('arrow'), rawText(t('Log in')));
    }
  };
  return formEl;
}

function draw() {
  side.classList.remove('open');
  const signin = !S.needsSetup && !S.user;
  document.body.classList.toggle('auth-page', signin);
  if (S.needsSetup) {
    document.querySelector('#shell').before(msg);
    side.hidden = menu.hidden = true;
    return app.replaceChildren(
      el('h2', {}, 'Set up your group'),
      form('setup', [['code', 'Setup code from terminal'], ['group', 'Group name'], ['rate', 'Interest % a month', 'number'],
        ['value', 'Value of one share (RWF)', 'number'], ['startShares', 'Manager shares per month', 'number'],
        ['start', 'Ikimina start date', 'date'],
        ['name', 'Manager name'], ['phone', 'Manager phone', 'tel'], ['password', 'Password (8+)', 'password']], 'Create group'));
  }
  if (signin) {
    side.hidden = menu.hidden = true;
    const card = el('section', { className: 'signin-card' },
      el('div', { className: 'signin-mark' }, signinIcon('lock')),
      el('p', { className: 'signin-eyebrow' }, registering ? 'New group' : 'Welcome back'),
      el('h2', { className: 'signin-title' }, 'Ikimina Pro'),
      el('p', { className: 'signin-tagline' }, registering ? 'Create your group account' : 'Savings group management'));
    card.setAttribute('aria-label', t('Sign in'));
    card.append(msg);
    if (registering) {
      card.append(languageSwitch(), el('p', { className: 'signin-intro' }, 'Register your group to get started.'),
        form('register', [['group', 'Group name'], ['name', 'Manager name'], ['phone', 'Phone number', 'tel'],
          ['password', 'Password (8+)', 'password']], 'Register group'),
        el('button', { type: 'button', onclick: () => { registering = false; draw(); } }, 'Back to sign in'));
    } else {
      card.append(languageSwitch(), el('p', { className: 'signin-intro' }, 'Sign in to securely access your group account.'),
        loginForm(),
        el('button', { type: 'button', onclick: () => { registering = true; draw(); } }, 'Register a group'),
        el('p', { className: 'signin-footnote' }, 'A trusted space for your community savings.'));
    }
    return app.replaceChildren(card);
  }
  document.querySelector('#shell').before(msg);
  side.hidden = false;
  const u = S.user;
  const pages = u.role === 'super_admin' ? PAGES.filter(p => p.id === 'admin') : PAGES.filter(p => p.id !== 'admin');
  const page = pages.find(p => p.id === here()) || pages[0];
  document.body.classList.toggle('dashboard-page', page.id === 'dashboard');
  const brand = u.role === 'super_admin' ? 'Ikimina Pro' : S.group.name;
  document.title = brand;
  document.querySelector('#brand-name').textContent = brand;
  side.replaceChildren(
    el('div', { className: 'sidebar-brand' }, icon('dashboard'), el('span', {}, rawText(brand))),
    ...pages.map(p => el('button', { className: p.id === page.id ? 'on' : '', onclick: () => { location.hash = p.id; } },
      icon(p.icon), el('span', { className: 'nav-label' }, p.label(u)))),
  );
  topActions.replaceChildren(...[
    dashboardAlerts(S),
    languageSwitch(),
    profileMenu(u),
  ].filter(Boolean));
  app.replaceChildren(
    el('header', { className: 'page-heading' },
      el('div', {}, el('h1', {}, page.label(u)),
        page.id === 'dashboard' && el('p', { className: 'soft' }, t('Welcome, {name}', { name: u.name })))),
    ...page.render(S).filter(Boolean));
}
async function load() {
  if (S?.user || (!S && here() === 'dashboard')) app.replaceChildren(
    ...Array.from({ length: 3 }, () => el('div', { className: 'skeleton', ariaHidden: 'true' })),
    ...(here() === 'dashboard' ? Array.from({ length: 3 }, () => el('div', { className: 'box chart-skeleton', ariaHidden: 'true' })) : []));
  const response = await fetch('/api/state');
  const state = await response.json();
  if (!response.ok) {
    S = { needsSetup: false, user: null };
    msg.textContent = t(state.error || 'Unable to load your group. Please sign in again.');
    msg.className = 'err';
    return draw();
  }
  S = state;
  if (S.isSuperAdmin) {
    const response = await fetch('/api/admin-groups');
    if (!response.ok) throw new Error('Could not load groups');
    S.groups = (await response.json()).groups;
  }
  draw();
}
load();
