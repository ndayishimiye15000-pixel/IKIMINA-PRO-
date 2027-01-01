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
  if (s.user.role === 'manager') {
    const expenseForm = form('expense', [
      ['date', 'Expense date', 'date'],
      ['amount', 'Expense amount (RWF)', 'number'],
      ['description', 'Expense description'],
    ], 'Record expense');
    const today = new Date().toISOString().slice(0, 10);
    expenseForm.elements.date.value = today < s.cycle.start ? s.cycle.start : today > s.cycle.end ? s.cycle.end : today;
    expenseForm.elements.date.min = s.cycle.start;
    expenseForm.elements.date.max = s.cycle.end;
    parts.push(el('h2', {}, icon('profit'), 'Cycle expenses'),
      el('p', { className: 'soft' }, t('Record expenses paid by the group. They reduce the profit shared at cycle close.')),
      expenseForm);
  }
  if (s.user.role === 'manager') {
    const settlement = s.settlement && !s.settlement.closed ? s.settlement : null;
    const closeout = [el('h2', {}, icon('paid'), 'Cycle close-out')];
    if (settlement) {
      const settlementRows = settlement.payouts.map(p => el('div', { className: 'transaction-row', role: 'row' },
        el('span', { role: 'cell', 'data-label': t('Member') }, rawText(p.member)),
        el('span', { role: 'cell', 'data-label': t('Shares') }, dashboardNumber(p.shares)),
        el('span', { role: 'cell', 'data-label': t('Share %') }, `${p.sharePercent.toFixed(2)}%`),
        el('span', { role: 'cell', 'data-label': t('Savings') }, rwf(p.savings)),
        el('span', { role: 'cell', 'data-label': t('Gross profit') }, rwf(p.grossProfit)),
        el('span', { role: 'cell', 'data-label': t('Charge') }, rwf(p.charge)),
        el('span', { role: 'cell', 'data-label': t('Net profit') }, rwf(p.netProfit)),
        el('span', { role: 'cell', 'data-label': t('Role reward') }, rwf(p.roleReward)),
        el('span', { role: 'cell', 'data-label': t('Deductions') }, rwf(p.deductions)),
        el('span', { role: 'cell', 'data-label': t('Cash adjustment') }, rwf(p.cashReduction)),
        el('strong', { role: 'cell', 'data-label': t('Amount to receive') }, rwf(p.amount)),
        p.remainingDebt > 0 && el('span', { role: 'cell', 'data-label': t('Remaining debt') }, rwf(p.remainingDebt))));
      const preview = el('div', {},
        el('h2', {}, icon('paid'), 'End-of-cycle share-out preview'),
        el('p', { className: 'soft' }, t('Cycle: {start} to {end}', { start: formatDate(settlement.start), end: formatDate(settlement.end) })),
        el('p', {}, t('Cash available after subscription: {amount}', { amount: rwf(settlement.cashAvailable) })),
        el('p', {}, t('Profit after expenses: {amount}', { amount: rwf(settlement.totalProfit) })),
        el('p', {}, settlement.profitCharges.map(charge => `${t(charge.name)}: ${rwf(charge.amount)}`).join(' · ')),
        el('p', {}, t('Total profit charges: {amount}', { amount: rwf(settlement.requiredProfitCharges) })),
        settlement.canClose && el('p', {}, t('Net profit after charges: {amount}', { amount: rwf(settlement.netProfit) })),
        settlement.chargeWarning && el('p', { className: 'err' }, t(settlement.chargeWarning)),
        settlement.canClose && el('p', {}, t('Total to receive: {amount}', { amount: rwf(settlement.totalPayout) })),
        el('p', {}, t('Cash difference: {amount}', { amount: rwf(settlement.cashDifference) })),
        el('p', {}, t('Rounding difference: {amount}', { amount: rwf(settlement.roundingDifference) })),
        settlement.cashShortfall > 0 && el('p', { className: 'err' }, t('Cash shortfall, allocated proportionally: {amount}', { amount: rwf(settlement.cashShortfall) })),
        settlement.unallocatedProfit !== 0 && el('p', { className: 'soft' }, t('Profit not allocated because no member paid shares: {amount}', { amount: rwf(settlement.unallocatedProfit) })),
        settlement.canClose && el('div', { className: 'transaction-table', role: 'table', ariaLabel: t('End-of-cycle payout preview') },
          el('div', { className: 'transaction-row transaction-head', role: 'row' },
            ...['Member', 'Shares', 'Share %', 'Gross profit', 'Charge', 'Net profit', 'Role reward', 'Savings', 'Deductions', 'Cash adjustment', 'Amount to receive', 'Remaining debt'].map(label =>
              el('span', { role: 'columnheader', 'data-label': t(label) }, t(label)))),
          ...settlementRows));
      closeout.push(preview);
    } else if (s.settlement?.closed) {
      closeout.push(el('p', { className: 'soft' }, t('This cycle has already been closed.')));
    } else {
      const nextOpen = new Date(`${s.cycle.start}T00:00:00Z`);
      nextOpen.setUTCDate(nextOpen.getUTCDate() + 1);
      closeout.push(el('p', { className: 'soft' },
        t('Cycle close-out opens on {date}', { date: formatDate(nextOpen.toISOString().slice(0, 10)) })));
    }
    closeout.push(el('button', {
      iconName: 'paid',
      disabled: !settlement || !settlement.canClose,
      onclick: async () => {
        const early = settlement.end < s.cycle.end || settlement.end === new Date().toISOString().slice(0, 10);
        const warning = early
          ? 'Urasoje igihe cyo kuzigama uyu munsi. Inguzanyo zitarishyurwa zirakurwa mu bwizigame, kandi ntushobora kubisubiza inyuma. '
          : '';
        if (!confirm(warning + t('Close this cycle and record these payouts?'))) return;
        await post('cycle/close', {});
      },
    }, 'Confirm and close cycle'));
    parts.push(el('section', { className: 'box' }, ...closeout));
  }
  if (s.user.role === 'manager' && s.expenses.length) {
    parts.push(el('h3', {}, t('Recorded expenses')),
      ...s.expenses.map(expense => {
        const box = el('div', { className: 'box' },
          el('strong', {}, rawText(expense.description)),
          el('span', { className: 'soft' }, ` · ${formatDate(expense.date)}`),
          el('div', {}, rwf(expense.amount)));
        // expenses outside the current cycle, or in a closed one, cannot be changed
        const locked = expense.date < s.cycle.start || expense.date > s.cycle.end
          || s.settlements.some(c => expense.date >= c.start && expense.date <= c.end);
        if (locked) return box;

        const date = el('input', { type: 'date', required: true, min: s.cycle.start, max: s.cycle.end, ariaLabel: t('Expense date') });
        date.value = expense.date;
        const amount = el('input', { type: 'number', required: true, min: 1, ariaLabel: t('Expense amount (RWF)') });
        amount.value = expense.amount;
        const description = el('input', { required: true, ariaLabel: t('Expense description') });
        description.value = expense.description;

        const editForm = el('form', { onsubmit: async event => {
          event.preventDefault();
          await post('editExpense', {
            expenseId: expense.id,
            date: date.value,
            amount: amount.value,
            description: description.value.trim(),
          });
        } }, date, amount, description,
        el('button', { type: 'submit', iconName: 'save' }, 'Save'));
        editForm.hidden = true;

        const remove = el('button', { type: 'button', onclick: async () => {
          if (!confirm(`Urashaka gusiba "${expense.description}" (${rwf(expense.amount)})?`)) return;
          await post('deleteExpense', { expenseId: expense.id });
        } }, 'Siba');
        box.append(remove);
        box.append(el('button', { type: 'button', onclick: () => { editForm.hidden = !editForm.hidden; } }, 'Hindura'), editForm);
        return box;
      }));
  }
  if (s.settlements.length) {
    parts.push(el('h2', {}, icon('paid'), 'Cycle payout history'),
      ...s.settlements.map((settlement, index) => el('section', { className: 'box' },
        index === 0 && s.user.role === 'manager' && el('button', { type: 'button', onclick: async () => {
          if (!confirm('Urashaka kongera gufungura iki gihe cyo kuzigama? Niba amafaranga yaramaze guhabwa abanyamuryango, banza uyagarure.')) return;
          await post('reopenCycle', { settlementId: settlement.id });
        } }, 'Ongera uyifungure'),
        el('h3', {}, t('Cycle: {start} to {end}', { start: formatDate(settlement.start), end: formatDate(settlement.end) })),
        el('p', { className: 'soft' }, t('Closed: {date}', { date: formatDate(settlement.closedAt) })),
        el('p', {}, t('Cash available after subscription: {amount}', { amount: rwf(settlement.cashAvailable) })),
        el('p', {}, t('Profit after expenses: {amount}', { amount: rwf(settlement.totalProfit) })),
        el('p', {}, settlement.profitCharges.map(charge => `${t(charge.name)}: ${rwf(charge.amount)}`).join(' · ')),
        el('p', {}, t('Total profit charges: {amount}', { amount: rwf(settlement.totalProfitCharges) })),
        el('p', {}, t('Net profit after charges: {amount}', { amount: rwf(settlement.netProfit) })),
        el('p', {}, t('Total paid: {amount}', { amount: rwf(settlement.totalPayout) })),
        el('p', {}, t('Cash difference: {amount}', { amount: rwf(settlement.cashDifference) })),
        el('p', {}, t('Rounding difference: {amount}', { amount: rwf(settlement.roundingDifference) })),
        settlement.cashShortfall > 0 && el('p', {}, t('Cash shortfall, allocated proportionally: {amount}', { amount: rwf(settlement.cashShortfall) })),
        ...settlement.payouts.map(p => el('p', {},
          `${p.member}: ${t('Shares')} ${dashboardNumber(p.shares)} (${p.sharePercent.toFixed(2)}%) · ${t('Gross profit')} ${rwf(p.grossProfit)} · ${t('Charge')} ${rwf(p.charge)} · ${t('Net profit')} ${rwf(p.netProfit)} · ${t('Role reward')} ${rwf(p.roleReward)} · ${t('Savings')} ${rwf(p.savings)} · ${t('Deductions')} ${rwf(p.deductions)} · ${t('Amount to receive')} ${rwf(p.amount)}`,
          ` · ${t('Cash adjustment')} ${rwf(p.cashReduction)}`,
          p.remainingDebt > 0 ? ` · ${t('Remaining debt')} ${rwf(p.remainingDebt)}` : '')))));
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
    el('label', {}, t('Loans need guarantors'), guarantors));
  if (s.user.role !== 'manager') parts.push(el('p', { className: 'soft' }, t('Only the group manager can change this setting.')));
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
