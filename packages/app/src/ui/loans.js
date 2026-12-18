// Loans page: guarantee requests, asking for a loan, and all loans.
function pageLoans(s) {
  const c = s.cycle;
  const askForm = c.maxMonths > 0 ? loanForm(c, s.people)
    : el('p', { className: 'soft' }, `Loans are closed. Next cycle starts ${c.nextStart}.`);
  return [
    el('p', { className: 'soft' }, `Free savings: ${rwf(s.me.free)}. This is how much you can still guarantee.`),
    ...(s.asks.length ? [el('h2', {}, 'Guarantee requests'), ...s.asks.map(a => el('div', { className: 'box' },
      `${a.name} asks ${rwf(a.amount)} for ${a.months} months. Will you guarantee?`,
      el('div', {}, el('button', { onclick: () => post('agree', { loanId: a.loan_id }) }, 'Agree'),
        el('button', { onclick: () => confirm('Decline? The loan request will close.') && post('decline', { loanId: a.loan_id }) }, 'Decline'))))] : []),
    el('h2', {}, 'Ask for a loan'),
    el('p', { className: 'soft' }, 'You need 2 guarantors. Your savings and theirs set your limit. Pick them to see it. Above it, the manager decides. Save every month by the 30th.'),
    c.month > 0 && el('p', { className: 'soft' }, `Cycle month ${c.month} of 12`),
    askForm,
    el('h2', {}, 'Loans'),
    ...(s.loans.length ? s.loans.map(loanBox) : [el('p', { className: 'soft' }, 'No loans yet.')]),
  ];
}
