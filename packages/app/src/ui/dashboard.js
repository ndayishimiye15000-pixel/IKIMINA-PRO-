// Dashboard page: my account, and the group numbers.
function pageDashboard(s) {
  const u = s.user, c = s.cycle, g = s.group;
  const staff = u.role === 'manager' || u.role === 'treasurer';
  const mine = s.members.find(m => m.id === u.memberId);
  const parts = [];
  if (c.month > 0) parts.push(el('p', { className: 'soft' }, t('Cycle month {month} of 12', { month: c.month })));
  if (!(g.monthly > 0)) parts.push(el('p', {}, t(u.role === 'manager' ? 'Set the value of a share in Settings to begin.' : 'The value of a share is not set yet.')));
  if (mine) {
    parts.push(el('h2', {}, 'My account'),
      el('div', { className: 'cards' },
        card('My savings', rwf(mine.savings)),
        card('Shares held', String(mine.held), g.groupShares ? t('of {shares} ({percent}%)', { shares: g.groupShares, percent: mine.percent }) : ''),
        card('Estimated return', rwf(mine.back), t('{percent}% of the profit so far', { percent: mine.percent })),
        mine.dues && card('Monthly saving', rwf(mine.dues.monthly), t('{count} share(s)', { count: mine.shares })),
        mine.dues && mine.dues.penalty > 0 && card('Penalty to pay', rwf(mine.dues.penalty))),
      mine.dues && el('p', { className: 'soft' }, duesLine(mine.dues)));
  }
  const cards = [
    card('Total savings', rwf(g.totalSavings)),
    card('Total shares', String(g.groupShares)),
    card('Profit so far', rwf(g.pool), t('Loan interest and penalties paid this cycle')),
  ];
  const late = s.members.filter(m => m.dues && m.dues.status === 'late');
  if (staff) {
    const open = s.loans.filter(l => l.status === 'approved');
    const waiting = s.loans.filter(l => l.actions.some(a => a === 'review' || a === 'approve'));
    cards.push(
      card('Loans out', rwf(open.reduce((sum, l) => sum + (l.principalLeft || 0), 0)), t('{count} open', { count: open.length })),
      card('Loans waiting', String(waiting.length), t('for you to review or approve')),
      card('Late members', String(late.length)));
  }
  parts.push(el('h2', {}, 'Group'), el('div', { className: 'cards' }, ...cards));
  if (staff && late.length) {
    parts.push(el('h2', {}, icon('lateMember'), 'Late members'), ...late.map(m => el('div', { className: 'box' },
      rawText(m.name + ': ' + t('unpaid {amount}', { amount: rwf(m.dues.owed) }) + (m.dues.penalty > 0 ? ', ' + t('penalty {amount}', { amount: rwf(m.dues.penalty) }) : '')))));
  }
  if (g.monthly > 0) {
    parts.push(el('p', { className: 'soft' }, t("Each member's return = profit x own savings / everyone's savings. It is an estimate and changes when more is paid or saved.")));
  }
  return parts;
}
