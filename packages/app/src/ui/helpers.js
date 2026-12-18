// Pieces used by more than one page.
function loanForm(c, people) {
  const f = form('loans', [['amount', 'Amount', 'number'], ['months', `Months (1 to ${c.maxMonths})`, 'number'],
    ['g1', 'Guarantor 1', 'select', people], ['g2', 'Guarantor 2', 'select', people]], 'Send request');
  f.elements.months.min = 1;
  f.elements.months.max = c.maxMonths;
  const info = el('p', { className: 'soft' });
  const why = el('input', { name: 'reason', placeholder: 'Why do you need more? (short)', maxLength: 100, hidden: true });
  f.insertBefore(info, f.lastChild);
  f.insertBefore(why, f.lastChild);
  let limit = null;
  const check = () => {
    const over = limit != null && Number(f.elements.amount.value) > limit;
    why.hidden = !over;
    why.required = over;
    if (over) info.textContent = `This is above your limit of ${rwf(limit)}. Write a reason. The treasurer will check and the manager will decide.`;
    else if (limit != null) info.textContent = `With these guarantors you can ask up to ${rwf(limit)}.`;
  };
  const refresh = async () => {
    limit = null;
    info.textContent = '';
    why.hidden = true;
    why.required = false;
    const g1 = f.elements.g1.value, g2 = f.elements.g2.value;
    if (!g1 || !g2) return;
    const r = await fetch('/api/limit', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ g1: Number(g1), g2: Number(g2) }) });
    const out = await r.json();
    if (!r.ok) { info.textContent = out.error; return; }
    limit = out.limit;
    check();
  };
  f.elements.g1.onchange = f.elements.g2.onchange = refresh;
  f.elements.amount.oninput = check;
  return f;
}

function savingForm(m, sv) {
  const f = form('savings', [['amount', sv ? `Amount saved (whole shares of ${rwf(sv)})` : 'Amount saved', 'number']], 'Save money', { memberId: m.id });
  const note = el('p', { className: 'soft' });
  f.insertBefore(note, f.lastChild);
  f.elements.amount.oninput = () => {
    const n = Number(f.elements.amount.value);
    if (!sv || !n) { note.textContent = ''; return; }
    const lo = Math.floor(n / sv) * sv;
    note.textContent = n % sv === 0 ? `= ${n / sv} share(s)`
      : `Not whole shares. Use ${lo > 0 ? rwf(lo) + ' or ' : ''}${rwf(lo + sv)}.`;
  };
  if (m.dues && m.dues.owed > 0) { f.elements.amount.value = m.dues.owed; f.elements.amount.oninput(); }
  return f;
}

function entryRow(e) {
  return el('div', { className: 'soft' }, `${e.date}: ${rwf(e.amount)} `,
    el('button', { onclick: () => {
      const v = prompt('Correct amount (RWF)', e.amount);
      if (v) post('editSaving', { savingId: e.id, amount: Number(v) });
    } }, 'Edit'),
    el('button', { onclick: () => confirm(`Delete ${rwf(e.amount)} saved on ${e.date}?`) && post('voidSaving', { savingId: e.id }) }, 'Delete'));
}

function duesLine(d) {
  const by = d.deadline;
  if (d.status === 'paid') return 'This month: full shares saved.';
  if (d.status === 'due') return `This month: save ${rwf(d.owed)} by ${by}.`;
  return `LATE. Unpaid shares: ${rwf(d.owed)}. Penalty is 5% a month on what is unpaid, and it compounds.`;
}

function loanBox(l) {
  const has = a => l.actions.includes(a);
  return el('div', { className: 'box' },
    el('b', {}, l.name + ': ' + rwf(l.amount)),
    el('div', { className: 'soft' }, `${l.months} months, ${Number(l.interest_rate)}% a month, ${l.status}`),
    l.status === 'approved' && el('div', {}, 'Balance: ' + rwf(l.principalLeft)),
    l.status === 'approved' && el('div', {}, `This month's interest: ${rwf(l.monthInterest)}. Pay by ${l.dueDate}.`),
    l.capitalized > 0 && el('div', { className: 'soft' }, 'Unpaid interest added to balance: ' + rwf(l.capitalized)),
    l.overdue && el('div', {}, 'Overdue since ' + l.endDate),
    l.over_limit && el('div', {}, `Above the limit: asked ${rwf(l.amount)}, savings cover ${rwf(l.limit_amount)}. Reason: ${l.limit_reason}`),
    l.guarantors.length > 0 && el('div', { className: 'soft' }, 'Guarantors: ' + l.guarantors.map(g => `${g.name} (${g.status})`).join(', ')),
    l.status === 'pending' && l.guarantors.length > 0 && !l.actions.includes('review') &&
      el('div', {}, 'Waiting for both guarantors to agree.'),
    l.status === 'approved' && l.locked.length > 0 &&
      el('div', { className: 'soft' }, 'Locked savings: ' + l.locked.map(x => `${x.name} ${rwf(x.amount)}`).join(', ')),
    ...l.taken.map(x => el('div', {}, `Taken from savings on ${x.date}: ${x.name} ${rwf(x.amount)}`)),
    l.left != null && el('div', {}, 'Left to pay: ' + rwf(l.left)),
    ...l.charges.map(c => el('div', {}, `Charge ${rwf(c.amount)}: ${c.reason} (${c.approved ? 'approved' : 'waiting'}) `,
      !c.approved && l.status === 'approved' && has('approveCharge') &&
        el('button', { onclick: () => post('approveCharge', { chargeId: c.id }) }, 'Approve charge'))),
    ...['review', 'approve', 'reject'].filter(has).map(a =>
      el('button', {
        onclick: () => confirm(a === 'approve' && l.over_limit ? 'This loan is above the limit. Approve it as an exception?' : a + ' this loan?')
          && post(a, { loanId: l.id }),
      }, a === 'approve' && l.over_limit ? 'Approve (above limit)' : a[0].toUpperCase() + a.slice(1))),
    has('repay') && form('repay', [['amount', 'Amount paid', 'number']], 'Save payment', { loanId: l.id }),
    has('charge') && form('charge', [['amount', 'Charge amount', 'number'], ['reason', 'Reason']], 'Add charge', { loanId: l.id }));
}

function card(label, value, hint) {
  return el('div', { className: 'box' }, el('div', { className: 'soft' }, label), el('div', { className: 'sum' }, value),
    hint && el('div', { className: 'soft' }, hint));
}
