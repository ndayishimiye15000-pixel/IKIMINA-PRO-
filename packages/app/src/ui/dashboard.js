// Dashboard page: all numbers come from the database state.
function dashboardChart(index) {
  const d = S.dashboard;
  const values = index === 0 ? d.savings.map(v => [v]) : index === 1 ? d.loans : d.money;
  if (!values.some(v => v.some(n => Number(n) > 0))) {
    return el('div', { className: 'empty' }, t('none'));
  }
  const max = Math.max(1, ...values.flat());
  const colors = index === 2 ? ['#0a9a4c', '#e02b2b'] : ['#0b55e0', '#0a9a4c'];
  const x = k => 25 + k * 50;
  const y = v => 130 - v / max * 115;
  const svg = el('svg', { viewBox: '0 0 300 150', role: 'img', 'aria-label': t('charts')[index] });
  if (index === 0) {
    const points = values.map((v, k) => x(k) + ',' + y(v[0])).join(' ');
    svg.innerHTML =
      `<polygon points="25,130 ${points} ${x(values.length - 1)},130" fill="#0b55e022"/>` +
      `<polyline points="${points}" fill="none" stroke="#0b55e0" stroke-width="3"/>`;
  } else {
    values.forEach((v, k) => v.forEach((n, j) => {
      const rect = el('rect', { x: x(k) - 13 + j * 14, y: y(n), width: 12, height: 130 - y(n), rx: 2, fill: colors[j] });
      rect.innerHTML = `<title>${rwf(n)}</title>`;
      svg.append(rect);
    }));
  }
  d.months.forEach((month, k) => {
    const label = el('text', { x: x(k), y: 147, 'text-anchor': 'middle', 'font-size': 10 });
    label.textContent = month;
    svg.append(label);
  });
  const legendNames = t('legend')[index];
  const legend = el('div', { className: 'legend' });
  if (legendNames.length) {
    legendNames.forEach((name, i) => {
      const item = el('span', {}, name);
      item.style.setProperty('--k', colors[i]);
      legend.append(item);
    });
  }
  return el('div', { className: 'chart' }, legend, svg);
}

function pageDashboard(s) {
  const d = s.dashboard;
  if (!d) return [el('p', { className: 'soft' }, t('none'))];
  const icons = ['🐷', '👥', '💰', '⚠️', '🪙', '📄', '✅', '👛'];
  const cards = el('section', { className: 'cards' },
    ...d.cards.map((value, i) => el('div', { className: 'box' },
      el('i', {}, icons[i]),
      el('p', {}, t('cards')[i]),
      el('div', { className: 'sum' }, i === 1 ? String(value) : rwf(value)))));

  const charts = el('section', { className: 'charts' },
    ...t('charts').map((title, i) => el('div', { className: 'panel' },
      el('h2', {}, title), dashboardChart(i))));

  let transactionBody;
  if (!d.transactions.length) {
    transactionBody = el('div', { className: 'empty' }, t('none'));
  } else {
    const head = el('tr', {},
      el('th', {}, t('date')), el('th', {}, t('activity')),
      el('th', {}, t('member')), el('th', {}, t('amount')));
    transactionBody = el('table', {}, head,
      ...d.transactions.map(row => el('tr', {},
        el('td', {}, row.date),
        el('td', {}, t(row.activity)),
        el('td', {}, row.name),
        el('td', {}, rwf(row.amount)))));
  }

  const bottom = el('section', { className: 'bottom' },
    el('div', { className: 'panel' },
      el('h2', {}, t('recent')),
      el('div', { className: 'scroll' }, transactionBody)),
    el('div', { className: 'greet' },
      el('h3', {}, t('hello')),
      el('p', {}, t('health')),
      el('p', { className: 'greet-emoji' }, '🌱🪙')));

  const head = el('header', { className: 'dashboard-head' },
    el('div', { className: 'grow' }, el('h1', {}, t('dashboard')), el('span', {}, t('welcome'))));
  return [head, cards, charts, bottom];
}
