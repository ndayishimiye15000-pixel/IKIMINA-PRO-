// Settings page: share value and saving cycle (manager), and password (everyone).
function pageSettings(s) {
  const parts = [];
  parts.push(el('h2', {}, icon('groupName'), 'Group name'));
  if (s.user.role === 'manager') {
    const name = el('input', { name: 'name', value: s.group.name, required: true, minLength: 2, maxLength: 60, ariaLabel: 'Group name' });
    const saveName = el('button', { type: 'submit', iconName: 'save' }, 'Save');
    const nameForm = el('form', { onsubmit: async event => {
      event.preventDefault();
      const trimmed = name.value.trim();
      if (trimmed.length < 2 || trimmed.length > 60) {
        msg.textContent = t('Group name must be 2 to 60 characters');
        msg.className = 'err';
        name.focus();
        return;
      }
      const out = await put('group/name', { name: trimmed });
      if (!out) return;
      s.group.name = out.name;
      document.title = out.name;
      document.querySelector('#brand-name').textContent = out.name;
      name.value = out.name;
    } }, el('label', {}, icon('groupName'), 'Group name', name), saveName);
    parts.push(nameForm);
  } else {
    parts.push(el('input', { value: s.group.name, readOnly: true, ariaLabel: 'Group name' }),
      el('p', { className: 'soft' }, t('Only the group manager can change the group name.')));
  }
  if (s.user.role === 'manager') {
    const cf = form('cycle', [['start', 'Start date', 'date'], ['end', 'End date', 'date']], 'Save saving cycle');
    cf.elements.start.value = s.cycle.start;
    cf.elements.end.value = s.cycle.end;
    const minEnd = start => {
      const next = new Date(`${start}T12:00:00`);
      next.setDate(next.getDate() + 1);
      return next.toISOString().slice(0, 10);
    };
    cf.elements.end.min = minEnd(s.cycle.start);
    cf.elements.start.onchange = () => { cf.elements.end.min = minEnd(cf.elements.start.value); };
    const sf = form('shares', [['value', 'Value of one share (RWF)', 'number']], 'Save share');
    sf.elements.value.value = s.group.shareValue || '';
    parts.push(el('h2', {}, icon('shareValue'), 'Share'), sf, el('h2', {}, icon('cycleStart'), 'Saving cycle'),
      el('p', { className: 'soft' }, t('Choose the start and end dates for the saving cycle.')), cf);
  }
  const guarantors = el('input', {
    type: 'checkbox',
    role: 'switch',
    checked: s.group.loansNeedGuarantors,
    disabled: s.user.role !== 'manager',
    ariaLabel: t('Loans need guarantors'),
  });
  if (s.user.role === 'manager') {
    guarantors.onchange = async () => {
      const previous = !guarantors.checked;
      guarantors.disabled = true;
      const out = await put('group/loan-guarantors', { enabled: guarantors.checked });
      if (!out) guarantors.checked = previous;
      else s.group.loansNeedGuarantors = out.loansNeedGuarantors;
      guarantors.disabled = false;
    };
  }
  parts.push(el('h2', {}, icon('guarantee'), 'Loans need guarantors'),
    el('label', {}, t('Loans need guarantors'), guarantors),
    s.user.role !== 'manager' && el('p', { className: 'soft' }, t('Only the group manager can change this setting.')));
  parts.push(el('h2', {}, icon('password'), 'Change password'),
    form('password', [['old', 'Old password', 'password'], ['password', 'New password (8+)', 'password']], 'Change password'));
  if (s.user.role === 'manager') {
    parts.push(el('h2', {}, icon('resetPassword'), 'Reset a group member password'),
      el('p', { className: 'soft' }, 'Set a temporary password for a user in your group and share it with them securely.'),
      form('reset-password', [['phone', 'User phone number', 'tel'], ['password', 'Temporary password (8+)', 'password']], 'Reset password'));
  }
  return parts;
}

function pageAdmin(s) {
  const groups = s.groups.map(g => {
    const nameInput = el('input', { value: g.name, required: true, minLength: 2, maxLength: 60, ariaLabel: t('Group name for {name}', { name: g.name }) });
    const nameHeading = el('b', {}, rawText(g.name));
    const saveName = el('button', { iconName: 'save', onclick: async () => {
      const trimmed = nameInput.value.trim();
      if (trimmed.length < 2 || trimmed.length > 60) {
        msg.textContent = t('Group name must be 2 to 60 characters');
        msg.className = 'err';
        nameInput.focus();
        return;
      }
      const out = await put('admin-group/name', { groupId: g.id, name: trimmed });
      if (!out) return;
      g.name = out.name;
      nameInput.value = out.name;
      nameHeading.textContent = out.name;
      nameInput.setAttribute('aria-label', t('Group name for {name}', { name: out.name }));
    } }, 'Save name');
    const status = el('select', { ariaLabel: t('Status for {name}', { name: g.name }) },
      el('option', { value: 'active', selected: g.status === 'active' }, 'Active'),
      el('option', { value: 'suspended', selected: g.status === 'suspended' }, 'Suspended'));
    const statusLabel = el('label', {}, icon(status.value === 'suspended' ? 'suspend' : 'reactivate'), 'Group status', status);
    const expires = el('input', { type: 'date', ariaLabel: t('Subscription expiry for {name}', { name: g.name }) });
    expires.value = g.subscriptionExpiresAt || '';
    const saveGroup = el('button', { iconName: status.value === 'suspended' ? 'suspend' : 'reactivate', onclick: () => post('admin-group', {
      groupId: g.id, status: status.value, subscriptionExpiresAt: expires.value,
    }) }, 'Save group');
    status.onchange = () => {
      saveGroup.iconName = status.value === 'suspended' ? 'suspend' : 'reactivate';
      saveGroup.replaceChildren(icon(saveGroup.iconName), rawText(t('Save group')));
      statusLabel.replaceChildren(icon(status.value === 'suspended' ? 'suspend' : 'reactivate'), rawText(t('Group status')), status);
    };
    return el('div', { className: 'box' },
      nameHeading,
      el('label', {}, icon('groupName'), 'Group name', nameInput),
      saveName,
      el('div', { className: 'soft' }, g.managerName ? rawText(`${g.managerName} · ${g.managerPhone}`) : rawText(g.managerPhone || t('No manager account'))),
      statusLabel,
      el('label', {}, icon('subscriptionExpiry'), 'Subscription expiry (blank means no expiry)', expires),
      saveGroup);
  });
  return [
    el('p', { className: 'soft' }, icon('groupList'), 'Manage group access and subscriptions. Expired or suspended groups cannot sign in.'),
    ...(groups.length ? groups : [el('p', { className: 'empty-state soft' }, icon('groupList'), 'No groups registered yet.')]),
    el('h2', {}, icon('resetPassword'), 'Reset a manager password'),
    el('p', { className: 'soft' }, 'Set a temporary password and share it with the manager securely.'),
    form('reset-password', [['phone', 'Manager phone number', 'tel'], ['password', 'Temporary password (8+)', 'password']], 'Reset password'),
  ];
}
