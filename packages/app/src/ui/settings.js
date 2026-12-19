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
  if (s.user.role === 'manager') {
    parts.push(el('h2', {}, 'Reset a group member password'),
      el('p', { className: 'soft' }, 'Set a temporary password for a user in your group and share it with them securely.'),
      form('reset-password', [['phone', 'User phone number', 'tel'], ['password', 'Temporary password (8+)', 'password']], 'Reset password'));
  }
  return parts;
}

function pageAdmin(s) {
  const groups = s.groups.map(g => {
    const status = el('select', { ariaLabel: `Status for ${g.name}` },
      el('option', { value: 'active', selected: g.status === 'active' }, 'Active'),
      el('option', { value: 'suspended', selected: g.status === 'suspended' }, 'Suspended'));
    const expires = el('input', { type: 'date', ariaLabel: `Subscription expiry for ${g.name}` });
    expires.value = g.subscriptionExpiresAt || '';
    return el('div', { className: 'box' },
      el('b', {}, g.name),
      el('div', { className: 'soft' }, g.managerName ? `${g.managerName} · ${g.managerPhone}` : (g.managerPhone || 'No manager account')),
      el('label', {}, 'Group status', status),
      el('label', {}, 'Subscription expiry (blank means no expiry)', expires),
      el('button', { onclick: () => post('admin-group', {
        groupId: g.id, status: status.value, subscriptionExpiresAt: expires.value,
      }) }, 'Save group'));
  });
  return [
    el('p', { className: 'soft' }, 'Manage group access and subscriptions. Expired or suspended groups cannot sign in.'),
    ...(groups.length ? groups : [el('p', { className: 'soft' }, 'No groups registered yet.')]),
    el('h2', {}, 'Reset a manager password'),
    el('p', { className: 'soft' }, 'Set a temporary password and share it with the manager securely.'),
    form('reset-password', [['phone', 'Manager phone number', 'tel'], ['password', 'Temporary password (8+)', 'password']], 'Reset password'),
  ];
}
