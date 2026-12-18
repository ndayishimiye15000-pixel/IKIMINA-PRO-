// Settings page: share value and cycle start (manager), and password (everyone).
function pageSettings(s) {
  const parts = [];
  if (s.user.role === 'manager') {
    const cf = form('cycle', [['start', 'Cycle start date', 'date']], 'Save start date');
    cf.elements.start.value = s.cycle.start;
    const sf = form('shares', [['value', 'Value of one share (RWF)', 'number']], 'Save share');
    sf.elements.value.value = s.group.shareValue || '';
    parts.push(el('h2', {}, 'Share'), sf, el('h2', {}, 'Cycle start'),
      el('p', { className: 'soft' }, 'The first month of the 12-month cycle.'), cf);
  }
  parts.push(el('h2', {}, 'Change password'),
    form('password', [['old', 'Old password', 'password'], ['password', 'New password (8+)', 'password']], 'Change password'));
  return parts;
}
