import { addMonths, contributionDeadline } from './loan';

type Money = { date: string; amount: number };
const FINE_RATE = 5; // percent a month

/**
 * Every member saves the full shares (own shares x share value) each month, not later than the 30th.
 * `monthly(month)` gives what that month asks, so taking more shares raises it from the next month.
 * Savings pay the oldest unpaid month first and extra savings count for the next months.
 * When a month's deadline has passed and something is unpaid, a penalty of 5% is charged on the
 * unpaid savings plus the unpaid penalty, so it compounds. Penalty is paid apart from savings.
 */
export function monthlyDues(a: { monthly: (month: string) => number; from: string; today: string; saved: Money[]; fines: Money[] }) {
  const saved = [...a.saved].sort((x, y) => x.date.localeCompare(y.date));
  const fines = [...a.fines].sort((x, y) => x.date.localeCompare(y.date));
  let owed = 0, penalty = 0, credit = 0, i = 0, j = 0;
  const takeSaved = (until: string) => {
    while (i < saved.length && saved[i].date <= until && saved[i].date <= a.today) {
      const p = saved[i++].amount, x = Math.min(p, owed);
      owed -= x;
      credit += p - x;
    }
  };
  const takeFines = (until: string) => {
    while (j < fines.length && fines[j].date <= until && fines[j].date <= a.today) {
      penalty -= Math.min(fines[j++].amount, penalty);
    }
  };
  for (let month = a.from; month + '-01' <= a.today; month = addMonths(month + '-01', 1).slice(0, 7)) {
    const deadline = contributionDeadline(month + '-01');
    owed += a.monthly(month);
    const t = Math.min(credit, owed);
    owed -= t;
    credit -= t;
    takeSaved(deadline);
    takeFines(deadline);
    if (deadline < a.today && owed > 0) penalty += Math.round(((owed + penalty) * FINE_RATE) / 100);
  }
  takeSaved('9999-12-31');
  takeFines('9999-12-31');
  const deadline = contributionDeadline(a.today);
  const status = owed === 0 ? 'paid' : a.today > deadline || owed > a.monthly(a.today.slice(0, 7)) ? 'late' : 'due';
  return { owed, penalty, deadline, status };
}

/** High saving, high return: the profit is shared by how much each member saved. */
export function returnShare(pool: number, mine: number, total: number): number {
  if (pool <= 0 || mine <= 0 || total <= 0) return 0;
  return Number((BigInt(pool) * BigInt(mine)) / BigInt(total));
}

/** Whole shares in an amount. `rest` is what is left over (0 means the amount is exact). */
export function toShares(amount: number, value: number) {
  if (value <= 0) return { shares: 0, rest: amount };
  return { shares: Math.floor(amount / value), rest: amount % value };
}
