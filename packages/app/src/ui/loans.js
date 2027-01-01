// Loans page: guarantee requests, asking for a loan, and all loans.
function pageLoans(s) {
  const c = s.cycle;
  const askForm = c.maxMonths > 0 ? loanForm(c, s.people, s.group.loansNeedGuarantors, s.me.free)
    : el('p', { className: 'soft' }, t('Loans are closed. Next cycle starts {date}.', { date: formatDate(c.nextStart) }));
  const loanGuidance = s.group.loansNeedGuarantors
    ? 'You need 2 guarantors. Your savings and theirs set your limit. Pick them to see it. Above it, the manager decides. Save every month by the 30th.'
    : 'Loans can be requested without guarantors. Your savings set your limit. Above it, the manager decides. Save every month by the 30th.';
  const savingsNote = s.group.loansNeedGuarantors
    ? 'Free savings: {amount}. This is how much you can still guarantee.'
    : 'Your free savings: {amount}. This is what your savings can cover for a loan.';
  return [
    el('p', { className: 'soft' }, t(savingsNote, { amount: rwf(s.me.free) })),
    el('h2', {}, icon('guarantee'), 'Guarantee requests'),
    ...(s.asks.length ? s.asks.map(a => el('div', { className: 'box' },
      t('{name} asks {amount} for {months} months. Will you guarantee?', { name: a.name, amount: rwf(a.amount), months: a.months }),
      el('div', {}, el('button', { iconName: 'guarantee', onclick: () => post('agree', { loanId: a.loan_id }) }, 'Agree'),
        el('button', { iconName: 'reject', onclick: () => confirm(t('Decline? The loan request will close.')) && post('decline', { loanId: a.loan_id }) }, 'Decline'))))
      : [el('p', { className: 'empty-state soft' }, icon('guarantee'), t('No guarantee requests yet.'))]),
    el('h2', {}, icon('loanRequest'), 'Ask for a loan'),
    el('p', { className: 'soft' }, t(loanGuidance)),
    c.month > 0 && el('p', { className: 'soft' }, t('Cycle month {month} of {months}', { month: c.month, months: c.months })),
    askForm,
    el('h2', {}, icon('loans'), 'Loans'),
    ...(s.loans.length ? s.loans.map(loanBox) : [el('p', { className: 'empty-state soft' }, icon('loans'), t('No loans yet.'))]),
  ];
}
