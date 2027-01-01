// Pieces used by more than one page.
function loanForm(c, people, requiresGuarantors = true) {
  const fields = [['amount', t('Amount'), 'number'], ['months', t('Months (1 to {months})', { months: c.maxMonths }), 'number']];
  if (requiresGuarantors) fields.push(['g1', t('Guarantor 1'), 'select', people], ['g2', t('Guarantor 2'), 'select', people]);
  const f = form('loans', fields, t('Send request'));
  f.elements.months.min = 1;
  f.elements.months.max = c.maxMonths;
  const info = el('p', { className: 'soft' });
  const why = requiresGuarantors
    ? el('input', { name: 'reason', placeholder: t('Why do you need more? (short)'), maxLength: 100, hidden: true })
    : null;
  f.insertBefore(info, f.lastChild);
  if (why) f.insertBefore(why, f.lastChild);
  let limit = null;
  const check = () => {
    if (!requiresGuarantors) return;
    const over = limit != null && Number(f.elements.amount.value) > limit;
    why.hidden = !over;
    why.required = over;
    if (over) info.textContent = t('This is above your limit of {amount}. Write a reason. The treasurer will check and the manager will decide.', { amount: rwf(limit) });
    else if (limit != null) info.textContent = t(requiresGuarantors
      ? 'With these guarantors you can ask up to {amount}.'
      : 'With your savings you can ask up to {amount}.', { amount: rwf(limit) });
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
    if (!r.ok) { info.textContent = t(out.error); return; }
    limit = out.limit;
    check();
  };
  if (requiresGuarantors) f.elements.g1.onchange = f.elements.g2.onchange = refresh;
  if (requiresGuarantors) {
    f.elements.amount.oninput = check;
    check();
  }
  return f;
}

function savingForm(m, sv) {
  const f = form('savings', [['amount', sv ? t('Amount saved (whole shares of {amount})', { amount: rwf(sv) }) : t('Amount saved'), 'number']], t('Save money'), { memberId: m.id });
  const note = el('p', { className: 'soft' });
  f.insertBefore(note, f.lastChild);
  f.elements.amount.oninput = () => {
    const n = Number(f.elements.amount.value);
    if (!sv || !n) { note.textContent = ''; return; }
    const lo = Math.floor(n / sv) * sv;
    note.textContent = n % sv === 0 ? t('= {count} share(s)', { count: n / sv })
      : lo > 0 ? t('Not whole shares. Use {lower} or {upper}.', { lower: rwf(lo), upper: rwf(lo + sv) })
        : t('Not whole shares. Use {upper}.', { upper: rwf(lo + sv) });
  };
  if (m.dues && m.dues.owed > 0) { f.elements.amount.value = m.dues.owed; f.elements.amount.oninput(); }
  return f;
}

function entryRow(e) {
  return el('div', { className: 'soft' }, `${formatDate(e.date)}: ${rwf(e.amount)} `,
    el('button', { iconName: 'memberEdit', onclick: () => {
      const v = prompt(t('Correct amount (RWF)'), e.amount);
      if (v) post('editSaving', { savingId: e.id, amount: Number(v) });
    } }, t('Edit')),
    el('button', { iconName: 'savingsVoid', onclick: () => confirm(t('Delete {amount} saved on {date}?', { amount: rwf(e.amount), date: formatDate(e.date) })) && post('voidSaving', { savingId: e.id }) }, t('Delete')));
}

function duesLine(d) {
  const by = formatDate(d.deadline);
  if (d.status === 'paid') return t('This month: full shares saved.');
  if (d.status === 'due') return t('This month: save {amount} by {date}.', { amount: rwf(d.owed), date: by });
  return t('LATE. Unpaid shares: {amount}. Penalty is 5% a month on what is unpaid, and it compounds.', { amount: rwf(d.owed) });
}

function loanBox(l) {
  const has = a => l.actions.includes(a);
  const canPay = !l.reviewContext || Number(l.amount) <= l.reviewContext.availableCash;
  const statusIcons = { pending: 'pending', approved: 'approved', rejected: 'rejected', paid: 'paid', late: 'late' };
  const status = el('span', { className: `status status-${l.status}` }, icon(statusIcons[l.status] || 'loanRequest'), t(l.status));
  const summary = el('summary', { className: 'compact-summary' },
    el('span', { className: 'summary-person' }, el('b', {}, rawText(l.name)), el('span', { className: 'soft' }, `${l.months} ${t('months')}`)),
    el('span', { className: 'summary-facts' }, el('strong', {}, rwf(l.amount)), status));
  const details = el('div', { className: 'card-details' },
    el('div', { className: 'soft loan-meta' }, t('{months} months, {rate}% a month', { months: l.months, rate: Number(l.interest_rate) })),
    l.status === 'approved' && el('div', {}, t('Balance: {amount}', { amount: rwf(l.principalLeft) })),
    l.status === 'approved' && el('div', {}, t("This month's interest: {amount}. Pay by {date}.", { amount: rwf(l.monthInterest), date: formatDate(l.dueDate) })),
    l.capitalized > 0 && el('div', { className: 'soft' }, t('Unpaid interest added to balance: {amount}', { amount: rwf(l.capitalized) })),
    l.overdue && el('div', {}, t('Overdue since {date}', { date: formatDate(l.endDate) })),
    l.over_limit && el('div', {}, t('Above the limit: asked {amount}, savings cover {limit}. Reason: {reason}', { amount: rwf(l.amount), limit: rwf(l.limit_amount), reason: l.limit_reason })),
    l.reviewContext && el('div', { className: 'soft' },
      t('Member savings: {amount}', { amount: rwf(l.reviewContext.savings) }),
      el('br'),
      t('Unpaid loans: {amount}', { amount: rwf(l.reviewContext.unpaidLoans) }),
      el('br'),
      t('Amount above savings: {amount}', { amount: rwf(l.reviewContext.aboveSavings) }),
      el('br'),
      t('Group available cash: {amount}', { amount: rwf(l.reviewContext.availableCash) })),
    l.reviewContext && has('approve') && !canPay && el('div', { className: 'soft' }, t('Not enough group cash to approve this loan.')),
    l.guarantors.length > 0 && el('div', { className: 'soft' }, t('Guarantors: {people}', { people: l.guarantors.map(g => `${g.name} (${t(g.status)})`).join(', ') })),
    l.status === 'pending' && l.guarantors.some(g => g.status === 'declined') &&
      el('div', { className: 'soft' }, t('A guarantor declined. The treasurer must review before the manager decides.')),
    l.status === 'pending' && l.guarantors.length > 0 && !l.actions.includes('review') &&
      !l.guarantors.some(g => g.status === 'declined') &&
      el('div', {}, t('Waiting for both guarantors to agree.')),
    l.status === 'approved' && l.locked.length > 0 &&
      el('div', { className: 'soft' }, icon('pledge'), t('Locked savings: {people}', { people: l.locked.map(x => `${x.name} ${rwf(x.amount)}`).join(', ') })),
    ...l.taken.map(x => el('div', {}, icon('deduction'), t('Taken from savings on {date}: {name} {amount}', { date: formatDate(x.date), name: x.name, amount: rwf(x.amount) }))),
    l.left != null && el('div', {}, t('Left to pay: {amount}', { amount: rwf(l.left) })),
    ...l.charges.map(c => el('div', {}, t('Charge {amount}: {reason} ({status})', { amount: rwf(c.amount), reason: c.reason, status: t(c.approved ? 'approved' : 'waiting') }),
      !c.approved && l.status === 'approved' && has('approveCharge') &&
        el('button', { iconName: 'approve', onclick: () => post('approveCharge', { chargeId: c.id }) }, t('Approve charge')))),
    ...['review', 'approve', 'reject'].filter(a => has(a) && (a !== 'approve' || canPay)).map(a =>
      el('button', {
        iconName: a,
        onclick: () => confirm(a === 'approve' && l.over_limit ? t('This loan is above the limit. Approve it as an exception?') : t('{action} this loan?', { action: t(a) }))
          && post(a, { loanId: l.id }),
      }, a === 'approve' && l.over_limit ? t('Approve (above limit)') : t(a))),
    has('repay') && form('repay', [['amount', t('Amount paid'), 'number']], t('Save payment'), { loanId: l.id }),
    has('charge') && form('charge', [['amount', t('Charge amount'), 'number'], ['reason', t('Reason')]], t('Add charge'), { loanId: l.id }));
  return el('details', { className: 'box compact-card', open: !matchMedia('(max-width: 600px)').matches }, summary, details);
}

function card(label, value, hint) {
  const titleIcon = /monthly saving/i.test(label) ? 'savingsMonthly'
    : /shares/i.test(label) ? 'shares' : /savings|saving/i.test(label) ? 'savings' : /profit|return/i.test(label) ? 'profit'
    : /loan/i.test(label) ? 'loans' : /late|penalty/i.test(label) ? 'late' : 'dashboard';
  const shown = String(value);
  const number = Number(shown.replace(/[^\d]/g, ''));
  const countable = !shown.includes('-') && Number.isSafeInteger(number) && number > 0 && (/^RWF /.test(shown) || /^\d+$/.test(shown));
  const count = el('span', { className: 'count-value', ariaLabel: shown }, shown);
  if (countable && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const started = performance.now();
    const currency = shown.startsWith('RWF ');
    const tick = now => {
      const progress = Math.min(1, (now - started) / 600);
      const current = Math.floor(number * progress);
      count.textContent = currency ? rwf(current) : new Intl.NumberFormat(uiLanguage === 'rw' ? 'rw-RW' : 'en-RW').format(current);
      if (progress < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  return el('div', { className: 'box' }, el('div', { className: 'soft card-title' }, icon(titleIcon), t(label)), el('div', { className: 'sum' }, count),
    hint && el('div', { className: 'soft' }, hint));
}
