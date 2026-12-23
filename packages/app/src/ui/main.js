// Menu, page switching, login and first setup.
let S = null;
const side = document.querySelector('#side'), menu = document.querySelector('#menu');
const PAGES = [
  { id: 'dashboard', label: () => t('dashboard'), render: pageDashboard },
  { id: 'members', label: u => (u.role === 'member' ? t('mySavings') : t('members')), render: pageMembers },
  { id: 'loans', label: () => t('loans'), render: pageLoans },
  { id: 'settings', label: () => t('settings'), render: pageSettings },
];
const here = () => (location.hash || '#dashboard').slice(1);
menu.onclick = () => side.classList.toggle('open');
window.onhashchange = () => { if (S && S.user) draw(); };

function draw() {
  side.classList.remove('open');
  document.documentElement.lang = currentLang;
  const langBar = document.querySelector('#lang');
  const top = document.querySelector('#top');
  langBar.hidden = false;
  langBar.querySelectorAll('[data-l]').forEach(b => {
    b.className = b.dataset.l === currentLang ? 'on' : '';
    b.onclick = () => { currentLang = b.dataset.l; localStorage.setItem('ikimina-lang', currentLang); draw(); };
  });
  if (S.needsSetup || !S.user) {
    side.hidden = menu.hidden = top.hidden = true;
    langBar.hidden = true;
    app.style.margin = '0';
    if (S.needsSetup) {
      return app.replaceChildren(el('h2', {}, 'Set up your group'),
        form('setup', [['code', 'Setup code from terminal'], ['group', 'Group name'], ['rate', 'Interest % a month', 'number'],
          ['value', 'Value of one share (RWF)', 'number'], ['startShares', 'Manager shares per month', 'number'],
          ['start', 'Ikimina start date', 'date'],
          ['name', 'Manager name'], ['phone', 'Manager phone', 'tel'], ['password', 'Password (8+)', 'password']], 'Create group'));
    }
    app.style.margin = '';
    return app.replaceChildren(el('div', { className: 'box', style: 'max-width:420px;margin:80px auto' },
        el('h2', {}, t('login')),
        form('login', [['phone', t('phone'), 'tel'], ['password', t('password'), 'password']], t('login'))));
  }
  side.hidden = menu.hidden = top.hidden = false;
  const u = S.user, page = PAGES.find(p => p.id === here()) || PAGES[0];
  side.replaceChildren(
    el('div', { className: 'brand' }, el('i', { className: 'brand-mark' }, '🤝'), el('b', {}, 'IKIMINA PRO'), el('small', {}, t('slogan'))),
    ...PAGES.map(p => el('button', { className: p.id === page.id ? 'on' : '', onclick: () => { location.hash = p.id; } }, p.label(u))),
    el('p', { className: 'motto' }, currentLang === 'en' ? 'Together we grow' : 'Kuvana hamwe turushaho gutera imbere'),
    el('button', { className: 'out', onclick: () => post('logout', {}) }, '↪ ' + t('logout')));
  document.querySelector('#topWelcome').textContent = `${t('welcome')} ${u.name}`;
  app.replaceChildren(...page.render(S));
}
async function load() {
  S = await (await fetch('/api/state')).json();
  draw();
}
load();
