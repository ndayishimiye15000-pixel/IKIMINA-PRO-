// Members page: each member's savings, shares, penalty, and recording a new member.
function memberCard(s, m) {
  const u = s.user;
  const summary = el('summary', { className: 'compact-summary' },
    el('span', { className: 'avatar' }, (m.name || '?').trim().charAt(0).toUpperCase()),
    el('span', { className: 'summary-person' }, el('b', {}, icon('memberCard'), rawText(m.name)), el('span', { className: 'soft' }, icon('phone'), rawText(m.phone))),
    el('span', { className: 'summary-facts' }, el('strong', {}, icon('savings'), rwf(m.savings)),
      m.dues && el('span', { className: `status status-${m.dues.status}` }, icon(m.dues.status === 'paid' ? 'check' : 'late'), t(m.dues.status))));
  const details = el('div', { className: 'card-details' },
    el('div', { className: 'sum' }, icon('savings'), rwf(m.savings)),
    el('div', {}, icon('shares'), t('Shares held: {held}{more}', { held: m.held, more: s.group.groupShares ? ' ' + t('of {shares} ({percent}%)', { shares: s.group.groupShares, percent: m.percent }) : '' })),
    m.dues && el('div', { className: 'soft' }, icon('savingsMonthly'), t('Monthly saving: {amount} ({shares})', { amount: rwf(m.dues.monthly), shares: t('{count} share(s)', { count: m.shares }) })),
    el('div', {}, t('Estimated return: {amount}', { amount: rwf(m.back) })),
    el('div', { className: 'soft' }, t('{percent}% of the profit so far ({amount}).', { percent: m.percent, amount: rwf(s.group.pool) })),
    m.dues && el('div', { className: 'soft' }, duesLine(m.dues)),
    m.dues && m.dues.penalty > 0 && el('div', {}, t('Penalty to pay: {amount}', { amount: rwf(m.dues.penalty) })),
    m.dues && m.dues.penalty > 0 && m.record &&
      form('penaltyPaid', [['amount', t('Penalty paid'), 'number']], t('Save penalty'), { memberId: m.id }),
    u.role === 'manager' && m.id !== u.memberId && s.group.monthly > 0 &&
      form('setShares', [['shares', t('Set monthly shares ({value} each), from next month', { value: rwf(s.group.shareValue) }), 'number']], t('Set amount'), { memberId: m.id }),
    m.record && s.group.monthly > 0 &&
      form('moreShares', [['shares', t('Extra shares to save every month (from next month)'), 'number']], t('Add shares'), { memberId: m.id }),
    m.record && savingForm(m, s.group.shareValue),
    ...(m.entries && m.id !== u.memberId ? [el('div', { className: 'soft' }, icon('savingsHistory'), t('Latest entries (manager can correct):')), ...m.entries.map(entryRow)] : []));
  return el('details', { className: 'box compact-card', open: !matchMedia('(max-width: 600px)').matches }, summary, details);
}
function memberForm(s) {
  const u = s.user;
  const f = form('members', [['name', t('Name')], ['phone', t('Phone'), 'tel'],
    ['shares', t('Shares to save every month ({value} each)', { value: rwf(s.group.shareValue) }), 'number'],
    ['password', t('First password (8+)'), 'password']], t('Add person'));
  const planNote = el('p', { className: 'soft' });
  f.insertBefore(planNote, f.lastChild);
  f.elements.shares.oninput = () => {
    const n = Number(f.elements.shares.value);
    planNote.textContent = n > 0 ? t('Saves {monthly} every month, {yearly} in {months} months.', {
      monthly: rwf(n * s.group.shareValue), yearly: rwf(n * s.group.shareValue * s.cycle.months), months: s.cycle.months,
    }) : '';
  };
  if (u.role === 'manager') {
    f.prepend(el('select', { name: 'role', ariaLabel: t('Role') }, el('option', { value: 'member' }, t('Member')), el('option', { value: 'treasurer' }, t('Treasurer'))));
  }
  return f;
}
function pageMembers(s) {
  const u = s.user;
  const parts = [
    el('p', { className: 'soft' }, s.group.monthly > 0
      ? t('One share is {value}. Each member chooses their shares and saves the same amount every month by the 30th. More shares, more return.', { value: rwf(s.group.shareValue) })
      : t('The value of a share is not set yet.')),
    ...(s.members.length ? s.members.map(m => memberCard(s, m)) : [el('p', { className: 'empty-state soft' }, icon('members'), t('No members yet.'))]),
  ];
  if (u.role === 'manager' || u.role === 'treasurer') {
    parts.push(    el('h2', {}, icon('memberAdd'), 'Record a member'),
      el('p', { className: 'soft' }, t('Each person chooses their own shares and saves the same amount every month for {months} months. The first month is saved now.', { months: s.cycle.months })),
      memberForm(s));
  }
  return parts;
}
