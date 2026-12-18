// Dashboard page: my account, and the group numbers.
function pageDashboard(s) {
  const u = s.user, c = s.cycle, g = s.group;
  const staff = u.role === 'manager' || u.role === 'treasurer';
  const mine = s.members.find(m => m.id === u.memberId);
  const parts = [];
  if (c.month > 0) parts.push(el('p', { className: 'soft' }, `Cycle month ${c.month} of 12`));
  if (!(g.monthly > 0)) parts.push(el('p', {}, u.role === 'manager' ? 'Set the value of a share in Settings to begin.' : 'The value of a share is not set yet.'));
  if (mine) {
    parts.push(el('h2', {}, 'My account'),
      el('div', { className: 'cards' },
        card('My savings', rwf(mine.savings)),
        card('Shares held', String(mine.held), g.groupShares ? `of ${g.groupShares} (${mine.percent}%)` : ''),
        card('Estimated return', rwf(mine.back), `${mine.percent}% of the profit so far`),
        mine.dues && card('Monthly saving', rwf(mine.dues.monthly), `${mine.shares} share${mine.shares === 1 ? '' : 's'}`),
        mine.dues && mine.dues.penalty > 0 && card('Penalty to pay', rwf(mine.dues.penalty))),
      mine.dues && el('p', { className: 'soft' }, duesLine(mine.dues)));
  }
  const cards = [
    card('Total savings', rwf(g.totalSavings)),
    card('Total shares', String(g.groupShares)),
    card('Profit so far', rwf(g.pool), 'Loan interest and penalties paid this cycle'),
  ];
  const late = s.members.filter(m => m.dues && m.dues.status === 'late');
  if (staff) {
    const open = s.loans.filter(l => l.status === 'approved');
    const waiting = s.loans.filter(l => l.actions.some(a => a === 'review' || a === 'approve'));
    cards.push(
      card('Loans out', rwf(open.reduce((sum, l) => sum + (l.principalLeft || 0), 0)), `${open.length} open`),
      card('Loans waiting', String(waiting.length), 'for you to review or approve'),
      card('Late members', String(late.length)));
  }
  parts.push(el('h2', {}, 'Group'), el('div', { className: 'cards' }, ...cards));
  if (staff && late.length) {
    parts.push(el('h2', {}, 'Late members'), ...late.map(m => el('div', { className: 'box' },
      `${m.name}: unpaid ${rwf(m.dues.owed)}` + (m.dues.penalty > 0 ? `, penalty ${rwf(m.dues.penalty)}` : ''))));
  }
  if (g.monthly > 0) {
    parts.push(el('p', { className: 'soft' }, `Each member's return = profit x own savings / everyone's savings. It is an estimate and changes when more is paid or saved.`));
  }
  return parts;
}
