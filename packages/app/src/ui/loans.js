// Loans page: guarantee requests, asking for a loan, and all loans.
function pageLoans(s) {
  const c = s.cycle;
  const askForm = c.maxMonths > 0 ? loanForm(c, s.people)
    : el('p', { className: 'soft' }, t('Loans are closed. Next cycle starts {date}.', { date: formatDate(c.nextStart) }));
  return [
    el('p', { className: 'soft' }, t('Free savings: {amount}. This is how much you can still guarantee.', { amount: rwf(s.me.free) })),
    ...(s.asks.length ? [el('h2', {}, 'Guarantee requests'), ...s.asks.map(a => el('div', { className: 'box' },
      t('{name} asks {amount} for {months} months. Will you guarantee?', { name: a.name, amount: rwf(a.amount), months: a.months }),
      el('div', {}, el('button', { onclick: () => post('agree', { loanId: a.loan_id }) }, 'Agree'),
        el('button', { onclick: () => confirm(t('Decline? The loan request will close.')) && post('decline', { loanId: a.loan_id }) }, 'Decline'))))] : []),
    el('h2', {}, 'Ask for a loan'),
    el('p', { className: 'soft' }, t('You need 2 guarantors. Your savings and theirs set your limit. Pick them to see it. Above it, the manager decides. Save every month by the 30th.')),
    c.month > 0 && el('p', { className: 'soft' }, t('Cycle month {month} of 12', { month: c.month })),
    askForm,
    el('h2', {}, 'Loans'),
    ...(s.loans.length ? s.loans.map(loanBox) : [el('p', { className: 'empty-state soft' }, icon('loans'), t('No loans yet.'))]),
  ];
}
