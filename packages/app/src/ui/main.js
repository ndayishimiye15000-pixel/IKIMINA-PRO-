// Menu, page switching, login and first setup.
let S = null;
const side = document.querySelector('#side'), menu = document.querySelector('#menu');
const PAGES = [
  { id: 'dashboard', label: () => 'Dashboard', render: pageDashboard },
  { id: 'members', label: u => (u.role === 'member' ? 'My savings' : 'Members'), render: pageMembers },
  { id: 'loans', label: () => 'Loans', render: pageLoans },
  { id: 'settings', label: () => 'Settings', render: pageSettings },
];
const here = () => (location.hash || '#dashboard').slice(1);
menu.onclick = () => side.classList.toggle('open');
window.onhashchange = () => { if (S && S.user) draw(); };

function draw() {
  side.classList.remove('open');
  if (S.needsSetup || !S.user) {
    side.hidden = menu.hidden = true;
    return app.replaceChildren(...(S.needsSetup
      ? [el('h2', {}, 'Set up your group'),
        form('setup', [['code', 'Setup code from terminal'], ['group', 'Group name'], ['rate', 'Interest % a month', 'number'],
          ['value', 'Value of one share (RWF)', 'number'], ['startShares', 'Manager shares per month', 'number'],
          ['start', 'Ikimina start date', 'date'],
          ['name', 'Manager name'], ['phone', 'Manager phone', 'tel'], ['password', 'Password (8+)', 'password']], 'Create group')]
      : [el('h2', {}, 'Log in'),
        form('login', [['phone', 'Phone', 'tel'], ['password', 'Password', 'password']], 'Log in')]));
  }
  side.hidden = menu.hidden = false;
  const u = S.user, page = PAGES.find(p => p.id === here()) || PAGES[0];
  side.replaceChildren(
    el('p', { className: 'soft' }, `${u.name} (${u.role})`),
    ...PAGES.map(p => el('button', { className: p.id === page.id ? 'on' : '', onclick: () => { location.hash = p.id; } }, p.label(u))),
    el('button', { className: 'out', onclick: () => post('logout', {}) }, 'Log out'));
  app.replaceChildren(el('h2', {}, page.label(u)), ...page.render(S));
}
async function load() {
  S = await (await fetch('/api/state')).json();
  draw();
}
load();
