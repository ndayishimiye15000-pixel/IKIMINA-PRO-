
export type Payment = { date: string; charges: number; interest: number; principal: number };

const pad = (n: number) => String(n).padStart(2, '0');
const monthIndex = (date: string) => {
  const [y, m] = date.split('-').map(Number);
  return y * 12 + (m - 1);
};

/** Add whole months to a YYYY-MM-DD date. Day is cut to the month end (31 Jan + 1 = 28 Feb). */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const total = m - 1 + months;
  const year = y + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${pad(month + 1)}-${pad(Math.min(d, last))}`;
}

/** Count calendar months inclusively, so Jan through Dec is a 12-month cycle. */
export function cycleMonths(cycleStart: string, cycleEnd = addMonths(cycleStart, 11)): number {
  return monthIndex(cycleEnd) - monthIndex(cycleStart) + 1;
}

/** Loan terms stop at the end of each configured saving cycle. */
export function cycleInfo(cycleStart: string, today: string, cycleEnd = addMonths(cycleStart, 11)) {
  const months = cycleMonths(cycleStart, cycleEnd);
  const diff = monthIndex(today) - monthIndex(cycleStart);
  if (diff < 0) return { started: false, month: 0, months, maxMonths: 0, thisStart: cycleStart.slice(0, 8) + '01', nextStart: cycleStart.slice(0, 8) + '01' };
  const cycle = Math.floor(diff / months);
  const month = (diff % months) + 1;
  const thisStart = addMonths(cycleStart, months * cycle).slice(0, 8) + '01';
  const nextStart = addMonths(cycleStart, months * (cycle + 1)).slice(0, 8) + '01';
  return { started: true, month, months, maxMonths: months - month, thisStart, nextStart };
}

/**
 * Monthly interest on the balance. Each month's interest is charged when the month starts
 * and is due on the month's last day (inclusive). Next day, whatever is unpaid is added to
 * the balance, so the next month's interest is charged on it too (compound).
 * Payments order: charges, this month's interest, added interest, principal.
 * `payments` hold the split saved when each payment was recorded, oldest first.
 */
export function statement(
  loan: { amount: number; rate: number; months: number; startDate: string },
  approvedCharges: number,
  payments: Payment[],
  today: string,
) {
  const r = Math.round(loan.rate * 100);
  const interestOn = (base: number) => Math.round((base * r) / 10000);
  let principal = loan.amount;
  let capitalized = 0;
  let interest = interestOn(principal);
  let chargesPaid = 0;
  let period = 1;
  const list = [...payments].sort((a, b) => a.date.localeCompare(b.date));
  let next = 0;

  for (let guard = 0; guard < 600; guard++) {
    const due = addMonths(loan.startDate, period);
    while (next < list.length && list[next].date <= due && list[next].date <= today) {
      const p = list[next++];
      chargesPaid += p.charges;
      const now = Math.min(p.interest, interest);
      interest -= now;
      capitalized = Math.max(0, capitalized - (p.interest - now));
      principal -= p.principal;
    }
    if (due >= today) break;
    capitalized += interest;
    interest = 0;
    period += 1;
    if (principal + capitalized > 0) interest = interestOn(principal + capitalized);
  }

  const charges = Math.max(0, approvedCharges - chargesPaid);
  const endDate = addMonths(loan.startDate, loan.months);
  const total = charges + interest + capitalized + principal;
  return {
    principal, capitalized, interest, charges, total,
    dueDate: addMonths(loan.startDate, period),
    endDate,
    overdue: total > 0 && today > endDate,
  };
}

/** Every member saves by the 30th of each month (last day in a short month like February). */
export function contributionDeadline(today: string): string {
  const [y, m] = today.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad(m)}-${pad(Math.min(30, last))}`;
}
