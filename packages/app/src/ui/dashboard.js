function dashboardNumber(value) {
  return new Intl.NumberFormat(uiLanguage === 'rw' ? 'rw-RW' : 'en-RW', { maximumFractionDigits: 0 }).format(value);
}

function chartSvg(title, values, mode) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 600 220');
  svg.setAttribute('role', 'img');
  const titleNode = document.createElementNS('http://www.w3.org/2000/svg', 'title');
  titleNode.textContent = t(title);
  svg.append(titleNode);
  const ns = 'http://www.w3.org/2000/svg';
  const line = (x1, y1, x2, y2, className) => {
    const node = document.createElementNS(ns, 'line');
    Object.entries({ x1, y1, x2, y2 }).forEach(([key, value]) => node.setAttribute(key, String(value)));
    node.setAttribute('class', className);
    return node;
  };
  const min = mode === 'line' ? Math.min(0, ...values.map(point => point.values[0])) : 0;
  const max = Math.max(1, ...values.flatMap(point => point.values));
  const left = 42, right = 588, top = 16, bottom = 174;
  const yFor = value => bottom - (value - min) / (max - min) * (bottom - top);
  svg.append(line(left, top, left, bottom, 'chart-axis'), line(left, yFor(0), right, yFor(0), 'chart-axis'));
  for (let i = 1; i <= 3; i++) {
    const y = bottom - (bottom - top) * i / 4;
    svg.append(line(left, y, right, y, 'chart-grid'));
  }
  if (mode === 'line') {
    const points = values.map((point, i) => ({
      x: left + (right - left) * (values.length < 2 ? .5 : i / (values.length - 1)),
      y: yFor(point.values[0]),
    }));
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', points.map((point, i) => `${i ? 'L' : 'M'}${point.x},${point.y}`).join(' '));
    path.setAttribute('class', 'chart-line');
    svg.append(path);
    for (const point of points) {
      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', String(point.x));
      dot.setAttribute('cy', String(point.y));
      dot.setAttribute('r', '4');
      dot.setAttribute('class', 'chart-dot');
      svg.append(dot);
    }
  } else {
    const seriesCount = Math.max(1, values[0]?.values.length || 1);
    const groupWidth = (right - left) / values.length;
    const barWidth = Math.min(18, groupWidth * .26 / seriesCount);
    values.forEach((point, i) => point.values.forEach((value, j) => {
      if (!value) return;
      const height = value / max * (bottom - top);
      const bar = document.createElementNS(ns, 'rect');
      bar.setAttribute('x', String(left + i * groupWidth + groupWidth / 2 + (j - (seriesCount - 1) / 2) * (barWidth + 3) - barWidth / 2));
      bar.setAttribute('y', String(bottom - height));
      bar.setAttribute('width', String(barWidth));
      bar.setAttribute('height', String(height));
      bar.setAttribute('rx', '3');
      bar.setAttribute('class', `chart-bar chart-series-${j}`);
      svg.append(bar);
    }));
  }
  values.forEach((point, i) => {
    if (values.length > 8 && i % 2) return;
    const text = document.createElementNS(ns, 'text');
    text.setAttribute('x', String(left + (right - left) * (values.length < 2 ? .5 : i / (values.length - 1))));
    text.setAttribute('y', '199');
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('class', 'chart-label');
    text.textContent = new Intl.DateTimeFormat(uiLanguage === 'rw' ? 'rw-RW' : 'en-RW', { month: 'short' })
      .format(new Date(`${point.month}-01T12:00:00`));
    svg.append(text);
  });
  return svg;
}

function dashboardChart(title, datasets, series, mode, iconName, maxMonths, description = '') {
  const periods = [...new Set([3, 6, maxMonths].filter(period => period <= maxMonths))];
  const selectedPeriod = Math.min(6, maxMonths);
  const select = el('select', { className: 'chart-period', ariaLabel: t('Chart period') },
    ...periods.map(period => el('option', { value: String(period), selected: period === selectedPeriod }, t('Last {count} months', { count: period }))));
  const plot = el('div', { className: 'chart-plot' });
  const drawChart = () => {
    const count = Number(select.value);
    const selected = datasets.slice(-count);
    const hasData = selected.some(point => point.values.some(value => value !== 0));
    plot.replaceChildren(hasData
      ? chartSvg(title, selected, mode)
      : el('div', { className: 'empty-state soft chart-empty' }, icon(iconName), t('No chart data yet.')));
  };
  select.onchange = drawChart;
  drawChart();
  const legend = series.length > 1 && el('div', { className: 'chart-legend' },
    ...series.map((label, i) => el('span', {}, el('i', { className: `chart-legend-dot chart-series-${i}` }), t(label))));
  return el('section', { className: 'box dashboard-chart' },
    el('div', { className: 'chart-header' }, el('h3', {}, t(title)), select),
    description && el('p', { className: 'soft chart-description' }, t(description)),
    legend,
    plot);
}

function dashboardAlerts(s) {
  const staff = s.user.role === 'manager' || s.user.role === 'treasurer';
  const late = s.members.filter(member => member.dues?.status === 'late');
  const waiting = staff ? s.loans.filter(loan => loan.actions.some(action => action === 'review' || action === 'approve')) : [];
  const alerts = [
    ...waiting.map(loan => t('Loan from {name} is waiting for your review', { name: loan.name })),
    ...late.map(member => t('{name} is late on savings', { name: member.name })),
  ];
  if (!alerts.length) return null;
  return el('details', { className: 'notification-menu' },
    el('summary', { ariaLabel: t('Notifications ({count})', { count: alerts.length }) },
      icon('bell'), el('span', { className: 'notification-count' }, String(alerts.length))),
    el('div', { className: 'notification-panel' },
      el('strong', {}, t('Notifications')),
      ...alerts.map(message => el('p', {}, message))));
}

function greeting(s) {
  const staff = s.user.role === 'manager' || s.user.role === 'treasurer';
  const mine = s.members.find(member => member.id === s.user.memberId);
  const late = staff
    ? s.members.filter(member => member.dues?.status === 'late').length
    : mine?.dues?.status === 'late' ? 1 : 0;
  const hour = new Date().getHours();
  const greetingKey = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const status = staff
    ? late ? t('{count} members are late', { count: late }) : t('No late members')
    : late ? t('Your savings are late') : t('Your savings are up to date');
  return el('section', { className: 'box dashboard-greeting' },
    el('div', {}, el('p', { className: 'greeting-kicker' }, t('Your group at a glance')),
      el('h2', {}, `${t(greetingKey)}, ${s.user.name}`),
      el('p', { className: 'soft' }, t(staff ? 'Here is your group’s latest activity.' : 'Here is your account’s latest activity.'))),
    el('span', { className: `status ${late ? 'status-late' : 'status-paid'}` },
      icon(late ? 'lateMember' : 'check'), status));
}

function recentTransactions(s) {
  const rows = s.dashboard.transactions;
  const types = { saving: 'Saving', repayment: 'Repayment', loan: 'Loan', penalty: 'Penalty' };
  const typeIcons = { saving: 'savingsAdd', repayment: 'repayment', loan: 'loanRequest', penalty: 'penaltyPayment' };
  const table = el('div', { className: 'transaction-table', role: 'table', ariaLabel: t('Recent transactions') });
  table.append(el('div', { className: 'transaction-row transaction-head', role: 'row' },
    ...['Date', 'Type', 'Member', 'Amount'].map(label => el('span', { role: 'columnheader', 'data-label': t(label) }, t(label)))));
  const shown = rows.slice(0, 5);
  for (const row of shown) {
    table.append(el('div', { className: 'transaction-row', role: 'row' },
      el('span', { role: 'cell', 'data-label': t('Date') }, formatDate(row.date)),
      el('span', { className: 'transaction-type', role: 'cell', 'data-label': t('Type') }, icon(typeIcons[row.type] || 'repayment'), t(types[row.type] || row.type)),
      el('span', { role: 'cell', className: 'transaction-member', 'data-label': t('Member') }, rawText(row.member)),
      el('strong', { role: 'cell', className: 'transaction-amount', 'data-label': t('Amount') }, rwf(row.amount))));
  }
  let expanded = false;
  const viewAll = rows.length > shown.length && el('button', {
    className: 'text-button',
    onclick: () => {
      expanded = !expanded;
      viewAll.textContent = t(expanded ? 'Show fewer' : 'View all');
      const extra = expanded ? rows.slice(5) : [];
      for (const row of [...table.querySelectorAll('.transaction-extra')]) row.remove();
      for (const row of extra) {
        table.append(el('div', { className: 'transaction-row transaction-extra', role: 'row' },
          el('span', { role: 'cell', 'data-label': t('Date') }, formatDate(row.date)),
          el('span', { className: 'transaction-type', role: 'cell', 'data-label': t('Type') }, icon(typeIcons[row.type] || 'repayment'), t(types[row.type] || row.type)),
          el('span', { role: 'cell', className: 'transaction-member', 'data-label': t('Member') }, rawText(row.member)),
          el('strong', { role: 'cell', className: 'transaction-amount', 'data-label': t('Amount') }, rwf(row.amount))));
      }
    },
  }, t('View all'));
  return el('section', { className: 'box recent-transactions' },
    el('div', { className: 'recent-header' }, el('h3', {}, t('Recent transactions')), viewAll),
    rows.length ? table : el('div', { className: 'empty-state soft' }, icon('repayment'), t('No transactions yet.')));
}

function pageDashboard(s) {
  const totals = s.dashboard.totals;
  const metrics = [
    ['Total savings', rwf(totals.savings), 'savings'],
    ...(s.group.shareValue > 0 ? [['Total shares', dashboardNumber(totals.shares), 'shares']] : []),
    ['Outstanding loans', rwf(totals.outstandingLoans), 'loans'],
    ['Total contributions', rwf(totals.contributions), 'savingsAdd'],
    ['Total loans issued', rwf(totals.loansIssued), 'loanRequest'],
    ['Total repayments', rwf(totals.repayments), 'repayment'],
    ...(s.dashboard.manager ? [
      ['Penalties collected', rwf(s.dashboard.manager.penaltiesCollected), 'penaltyPayment'],
      ['Penalties owed', rwf(s.dashboard.manager.penaltiesOwed), 'penaltyPayment'],
      ['Cycle profit', rwf(s.dashboard.manager.profit), 'profit'],
    ] : []),
  ].map(([label, value, iconName], index) => {
    const item = card(label, value);
    item.classList.add('dashboard-metric', `metric-${index + 1}`);
    item.querySelector('.card-title .icon').replaceWith(icon(iconName));
    return item;
  });
  const savingsData = s.dashboard.savingsTrend.map(point => ({ month: point.month, values: [point.amount] }));
  const loanData = s.dashboard.loansIssuedVsRepaid.issued.map((point, i) => ({
    month: point.month,
    values: [point.amount, s.dashboard.loansIssuedVsRepaid.repaid[i]?.amount || 0],
  }));
  const incomeData = s.dashboard.income.map(point => ({ month: point.month, values: [point.amount] }));
  return [
    greeting(s),
    el('section', { className: 'dashboard-metrics' }, ...metrics),
    el('section', { className: 'dashboard-charts' },
      dashboardChart('Savings trend', savingsData, [], 'line', 'savingsHistory', s.cycle.months),
      dashboardChart('Loans issued vs repaid', loanData, ['Loans issued', 'Repayments'], 'bar', 'loans', s.cycle.months),
      dashboardChart('Income', incomeData, [], 'bar', 'profit', s.cycle.months, 'Loan interest and paid penalties')),
    recentTransactions(s),
  ];
}
