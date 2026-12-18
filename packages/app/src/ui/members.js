// Members page: each member's savings, shares, penalty, and recording a new member.
function memberCard(s, m) {
  const u = s.user;
  return el('div', { className: 'box' }, el("div", { className: "mhead" }, el("span", { className: "avatar" }, (m.name || "?").trim().charAt(0).toUpperCase()), el("span", {}, el("b", {}, m.name), el("div", { className: "soft" }, m.phone))),
    el('div', { className: 'sum' }, rwf(m.savings)),
    el('div', {}, `Shares held: ${m.held}` + (s.group.groupShares ? ` of ${s.group.groupShares} (${m.percent}%)` : '')),
    m.dues && el('div', { className: 'soft' }, `Monthly saving: ${rwf(m.dues.monthly)} (${m.shares} share${m.shares === 1 ? '' : 's'})`),
    el('div', {}, `Estimated return: ${rwf(m.back)}`),
    el('div', { className: 'soft' }, `${m.percent}% of the profit so far (${rwf(s.group.pool)}).`),
    m.dues && el('div', { className: 'soft' }, duesLine(m.dues)),
    m.dues && m.dues.penalty > 0 && el('div', {}, 'Penalty to pay: ' + rwf(m.dues.penalty)),
    m.dues && m.dues.penalty > 0 && m.record &&
      form('penaltyPaid', [['amount', 'Penalty paid', 'number']], 'Save penalty', { memberId: m.id }),
    u.role === 'manager' && m.id !== u.memberId && s.group.monthly > 0 &&
      form('setShares', [['shares', `Set monthly shares (${rwf(s.group.shareValue)} each), from next month`, 'number']], 'Set amount', { memberId: m.id }),
    m.record && s.group.monthly > 0 &&
      form('moreShares', [['shares', 'Extra shares to save every month (from next month)', 'number']], 'Add shares', { memberId: m.id }),
    m.record && savingForm(m, s.group.shareValue),
    ...(m.entries && m.id !== u.memberId ? [el('div', { className: 'soft' }, 'Latest entries (manager can correct):'), ...m.entries.map(entryRow)] : []));
}
function memberForm(s) {
  const u = s.user;
  const f = form('members', [['name', 'Name'], ['phone', 'Phone', 'tel'],
    ['shares', `Shares to save every month (${rwf(s.group.shareValue)} each)`, 'number'],
    ['password', 'First password (8+)', 'password']], 'Add person');
  const planNote = el('p', { className: 'soft' });
  f.insertBefore(planNote, f.lastChild);
  f.elements.shares.oninput = () => {
    const n = Number(f.elements.shares.value);
    planNote.textContent = n > 0 ? `Saves ${rwf(n * s.group.shareValue)} every month, ${rwf(n * s.group.shareValue * 12)} in 12 months.` : '';
  };
  if (u.role === 'manager') {
    f.prepend(el('select', { name: 'role', ariaLabel: 'Role' }, el('option', {}, 'member'), el('option', {}, 'treasurer')));
  }
  return f;
}
function pageMembers(s) {
  const u = s.user;
  const parts = [
    el('p', { className: 'soft' }, s.group.monthly > 0
      ? `One share is ${rwf(s.group.shareValue)}. Each member chooses their shares and saves the same amount every month by the 30th. More shares, more return.`
      : 'The value of a share is not set yet.'),
    ...s.members.map(m => memberCard(s, m)),
  ];
  if (u.role === 'manager' || u.role === 'treasurer') {
    parts.push(el('h2', {}, 'Record a member'),
      el('p', { className: 'soft' }, 'Each person chooses their own shares and saves the same amount every month for 12 months. The first month is saved now.'),
      memberForm(s));
  }
  return parts;
}
