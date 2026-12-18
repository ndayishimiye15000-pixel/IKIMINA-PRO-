#!/usr/bin/env bash
set -e
[ -f packages/shared/src/allocation.ts ] || { echo "Run this in the IKIMINA-PRO- folder"; exit 1; }
cat > packages/shared/src/loan.ts <<'IKI_EOF'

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

/** Ikimina runs in 12-month cycles. Month 1 may ask up to 11 months, month 11 only 1, month 12 none. */
export function cycleInfo(cycleStart: string, today: string) {
  const diff = monthIndex(today) - monthIndex(cycleStart);
  if (diff < 0) return { started: false, month: 0, maxMonths: 0, thisStart: cycleStart.slice(0, 8) + '01', nextStart: cycleStart.slice(0, 8) + '01' };
  const month = (diff % 12) + 1;
  const thisStart = addMonths(cycleStart, 12 * Math.floor(diff / 12)).slice(0, 8) + '01';
  const nextStart = addMonths(cycleStart, 12 * (Math.floor(diff / 12) + 1)).slice(0, 8) + '01';
  return { started: true, month, maxMonths: 12 - month, thisStart, nextStart };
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
IKI_EOF
cat > packages/shared/src/loan.test.ts <<'IKI_EOF'
import { expect, test } from 'vitest';
import { allocateRepayment } from './allocation';
import { addMonths, contributionDeadline, cycleInfo, statement } from './loan';

test('loan months shrink through the cycle', () => {
  expect(cycleInfo('2026-01-15', '2026-01-20').maxMonths).toBe(11);
  expect(cycleInfo('2026-01-15', '2026-02-01').maxMonths).toBe(10);
  expect(cycleInfo('2026-01-15', '2026-11-05').maxMonths).toBe(1);
  expect(cycleInfo('2026-01-15', '2026-12-31').maxMonths).toBe(0);
  expect(cycleInfo('2026-01-15', '2027-01-02').maxMonths).toBe(11);
  expect(cycleInfo('2026-01-15', '2027-01-02').nextStart).toBe('2028-01-01');
  expect(cycleInfo('2026-03-01', '2026-02-01').maxMonths).toBe(0);
});

test('adding months cuts to month end', () => {
  expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
  expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
});

const loan = { amount: 5000, rate: 5, months: 6, startDate: '2026-01-10' };

test('interest is charged up front and due on the month day', () => {
  expect(statement(loan, 0, [], '2026-01-10').total).toBe(5250);
  const due = statement(loan, 0, [], '2026-02-10');
  expect(due.capitalized).toBe(0);
  expect(due.interest).toBe(250);
});

test('unpaid interest is added and earns interest', () => {
  const a = statement(loan, 0, [], '2026-02-11');
  expect(a.capitalized).toBe(250);
  expect(a.interest).toBe(263);
  expect(a.total).toBe(5513);
  const b = statement(loan, 0, [], '2026-03-11');
  expect(b.capitalized).toBe(513);
  expect(b.interest).toBe(276);
});

test('paying the month interest in time stops compounding', () => {
  const pay = [{ date: '2026-02-05', charges: 0, interest: 250, principal: 0 }];
  const s = statement(loan, 0, pay, '2026-02-11');
  expect(s.capitalized).toBe(0);
  expect(s.interest).toBe(250);
  expect(s.principal).toBe(5000);
});

test('allocation and statement agree', () => {
  const s = statement(loan, 0, [], '2026-02-11');
  const a = allocateRepayment(s.total, { charges: s.charges, interest: s.interest + s.capitalized, principal: s.principal });
  expect(a.interest).toBe(513);
  expect(a.principal).toBe(5000);
  expect(a.excess).toBe(0);
});

test('monthly saving is due by the 30th', () => {
  expect(contributionDeadline('2026-03-10')).toBe('2026-03-30');
  expect(contributionDeadline('2026-02-10')).toBe('2026-02-28');
});

test('cycle start of the running cycle', () => {
  expect(cycleInfo('2026-01-15', '2026-05-01').thisStart).toBe('2026-01-01');
  expect(cycleInfo('2026-01-15', '2027-02-01').thisStart).toBe('2027-01-01');
});
IKI_EOF
cat > packages/shared/src/shares.ts <<'IKI_EOF'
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
IKI_EOF
cat > packages/shared/src/shares.test.ts <<'IKI_EOF'
import { expect, test } from 'vitest';
import { monthlyDues, returnShare, toShares } from './shares';

const base = { monthly: () => 1000, from: '2026-03', fines: [] as { date: string; amount: number }[] };

test('full shares saved in time: nothing owed', () => {
  expect(monthlyDues({ ...base, today: '2026-03-10', saved: [{ date: '2026-03-10', amount: 1000 }] }))
    .toEqual({ owed: 0, penalty: 0, deadline: '2026-03-30', status: 'paid' });
});

test('the 30th is still in time, the 31st is late with 5%', () => {
  expect(monthlyDues({ ...base, today: '2026-03-30', saved: [] })).toMatchObject({ owed: 1000, penalty: 0, status: 'due' });
  expect(monthlyDues({ ...base, today: '2026-03-31', saved: [] })).toMatchObject({ owed: 1000, penalty: 50, status: 'late' });
});

test('part of the shares leaves a penalty on the rest only', () => {
  expect(monthlyDues({ ...base, today: '2026-03-31', saved: [{ date: '2026-03-05', amount: 400 }] }))
    .toMatchObject({ owed: 600, penalty: 30 });
});

test('penalty compounds every month', () => {
  const s = monthlyDues({ ...base, today: '2026-06-11', saved: [{ date: '2026-03-10', amount: 1000 }] });
  expect(s).toMatchObject({ owed: 3000, penalty: 153, status: 'late' });
});

test('paying late stops new penalty, paying the penalty clears it', () => {
  const late = [{ date: '2026-04-05', amount: 1000 }];
  expect(monthlyDues({ ...base, today: '2026-04-20', saved: late })).toMatchObject({ owed: 1000, penalty: 50 });
  const fine = [{ date: '2026-04-06', amount: 50 }];
  expect(monthlyDues({ ...base, today: '2026-04-20', saved: late, fines: fine })).toMatchObject({ owed: 1000, penalty: 0 });
});

test('saving ahead covers the next months', () => {
  expect(monthlyDues({ ...base, today: '2026-06-11', saved: [{ date: '2026-03-01', amount: 5000 }] }))
    .toMatchObject({ owed: 0, penalty: 0, status: 'paid' });
});

test('more shares raise the monthly saving and the penalty from the next month', () => {
  const s = monthlyDues({ ...base, monthly: m => (m >= '2026-04' ? 2000 : 1000), today: '2026-05-01', saved: [{ date: '2026-03-01', amount: 1000 }] });
  expect(s).toMatchObject({ owed: 4000, penalty: 100, status: 'late' });
});

test('return follows savings', () => {
  expect(returnShare(1000, 3000, 12000)).toBe(250);
  expect(returnShare(1000, 0, 12000)).toBe(0);
  expect(returnShare(0, 3000, 12000)).toBe(0);
});

test('an amount turns into whole shares', () => {
  expect(toShares(10000, 1000)).toEqual({ shares: 10, rest: 0 });
  expect(toShares(10500, 1000)).toEqual({ shares: 10, rest: 500 });
  expect(toShares(500, 0)).toEqual({ shares: 0, rest: 500 });
});
IKI_EOF
cat > packages/db/src/007_shares.sql <<'IKI_EOF'
alter table groups add column share_value bigint not null default 0;
alter table groups add column start_shares int not null default 0;
alter table members add column joined_on date;
create table penalty_payments (
  id serial primary key,
  member_id int not null references members,
  amount bigint not null check (amount > 0),
  paid_on date not null
);
IKI_EOF
cat > packages/shared/src/guarantee.ts <<'IKI_EOF'
/**
 * Lock part of the savings of the borrower and the 2 guarantors for a loan.
 * Each person locks the same share of their free savings, so a guarantor with
 * more free savings carries more. Shares add up to the loan amount, or to all
 * free savings when the manager approved a loan above them.
 */
export function lockShares(amount: number, free: number[]): number[] {
  const total = free.reduce((a, b) => a + b, 0);
  if (total <= 0) return free.map(() => 0);
  if (amount >= total) return [...free]; // over the limit: lock all free savings
  const shares = free.map(f => Number((BigInt(amount) * BigInt(f)) / BigInt(total)));
  let rest = amount - shares.reduce((a, b) => a + b, 0);
  for (let i = 0; rest > 0 && i < 1000; i++) {
    const k = i % free.length;
    if (shares[k] < free[k]) { shares[k]++; rest--; }
  }
  return shares;
}

/** Split an unpaid amount between 2 guarantors by what each locked. Never above what they locked. */
export function splitCharge(unpaid: number, locked1: number, locked2: number): [number, number] {
  if (unpaid <= 0 || locked1 + locked2 <= 0) return [0, 0];
  let t1 = Math.min(locked1, Math.round((unpaid * locked1) / (locked1 + locked2)));
  const t2 = Math.min(locked2, unpaid - t1);
  t1 = Math.min(locked1, unpaid - t2);
  return [t1, t2];
}
IKI_EOF
cat > packages/shared/src/guarantee.test.ts <<'IKI_EOF'
import { expect, test } from 'vitest';
import { lockShares, splitCharge } from './guarantee';

test('locks the same share of each free savings', () => {
  expect(lockShares(60000, [20000, 30000, 50000])).toEqual([12000, 18000, 30000]);
});

test('shares always add up to the loan', () => {
  const s = lockShares(10, [1, 1, 1000]);
  expect(s.reduce((a, b) => a + b, 0)).toBe(10);
  expect(s[0] <= 1 && s[1] <= 1).toBe(true);
});

test('a loan above the free savings locks all of them', () => {
  expect(lockShares(100000, [20000, 30000, 50000])).toEqual([20000, 30000, 50000]);
  expect(lockShares(999999, [1, 2, 3])).toEqual([1, 2, 3]);
});

test('unpaid amount is split by what guarantors locked', () => {
  expect(splitCharge(150, 100, 100)).toEqual([75, 75]);
  expect(splitCharge(60, 100, 10)).toEqual([55, 5]);
  expect(splitCharge(300, 100, 100)).toEqual([100, 100]);
  expect(splitCharge(0, 100, 100)).toEqual([0, 0]);
});
IKI_EOF
cat > packages/db/src/008_share_buys.sql <<'IKI_EOF'
create table share_buys (
  id serial primary key,
  member_id int not null references members,
  shares int not null check (shares > 0),
  bought_on date not null
);
IKI_EOF
cat > packages/db/src/009_member_shares.sql <<'IKI_EOF'
alter table members add column shares int not null default 0;
update members set shares = (select start_shares from groups g where g.id = members.group_id);
IKI_EOF
cat > packages/db/src/010_share_changes.sql <<'IKI_EOF'
create table share_changes (
  id serial primary key,
  member_id int not null references members,
  shares int not null check (shares > 0),
  from_month text not null
);
IKI_EOF
cat > packages/db/src/004_cycles.sql <<'IKI_EOF'
alter table groups add column cycle_start date not null default current_date;
alter table loans add column start_date date;
update loans set start_date = current_date where status in ('approved', 'paid') and start_date is null;
update groups set interest_type = 'reducing';
IKI_EOF
cat > packages/db/src/005_guarantees.sql <<'IKI_EOF'
create table guarantees (
  loan_id int not null references loans,
  member_id int not null references members,
  status text not null default 'asked' check (status in ('asked','agreed','declined')),
  decided_on date,
  primary key (loan_id, member_id)
);
create table pledges (
  loan_id int not null references loans,
  member_id int not null references members,
  role text not null check (role in ('borrower','guarantor')),
  amount bigint not null check (amount >= 0),
  primary key (loan_id, member_id)
);
create table deductions (
  id serial primary key,
  loan_id int not null references loans,
  member_id int not null references members,
  amount bigint not null check (amount > 0),
  taken_on date not null
);
alter table repayments add column source text not null default 'cash'
  check (source in ('cash','savings'));
IKI_EOF
cat > packages/db/src/006_limits.sql <<'IKI_EOF'
alter table loans add column over_limit boolean not null default false;
alter table loans add column limit_amount bigint;
alter table loans add column limit_reason text;
IKI_EOF
cat > packages/app/src/app.ts <<'IKI_EOF'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { can, type Action, type Role } from '../../db/src/permissions';
import { allocateRepayment } from '../../shared/src/allocation';
import { lockShares, splitCharge } from '../../shared/src/guarantee';
import { addMonths, cycleInfo, statement } from '../../shared/src/loan';
import { monthlyDues, returnShare, toShares } from '../../shared/src/shares';

type User = { id: number; role: Role; groupId: number; memberId: number; name: string };

export async function migrate(db: any) {
  await db.exec('create table if not exists migrations (name text primary key)');
  for (const name of ['001_init.sql', '002_users.sql', '003_loan_flow.sql', '004_cycles.sql', '005_guarantees.sql', '006_limits.sql', '007_shares.sql', '008_share_buys.sql', '009_member_shares.sql', '010_share_changes.sql']) {
    const done = await db.query('select 1 from migrations where name = $1', [name]);
    if (done.rows.length) continue;
    const sql = readFileSync(new URL(`../../db/src/${name}`, import.meta.url), 'utf8');
    await db.transaction(async (tx: any) => {
      await tx.exec(sql);
      await tx.query('insert into migrations (name) values ($1)', [name]);
    });
  }
}

class Bad extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
const need = (ok: unknown, message = 'Not allowed', status = 403) => {
  if (!ok) throw new Bad(message, status);
};
const whole = (v: unknown, max = 1_000_000_000) => {
  const n = Number(v);
  need(Number.isSafeInteger(n) && n > 0 && n <= max, 'Enter a whole number above 0', 400);
  return n;
};
const text = (v: unknown, label: string) => {
  const s = String(v ?? '').trim();
  need(s && s.length <= 100, `Enter ${label}`, 400);
  return s;
};
const dateText = (v: unknown) => {
  const s = String(v ?? '');
  const d = new Date(s);
  need(/^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s,
    'Enter a valid date', 400);
  return s;
};
const hash = (password: unknown) => {
  const p = String(password ?? '');
  need(p.length >= 8, 'Password needs 8 or more characters', 400);
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(p, salt, 32).toString('hex')}`;
};
const matches = (password: unknown, stored: string) => {
  const [salt, key] = stored.split(':');
  return timingSafeEqual(scryptSync(String(password ?? ''), salt, 32), Buffer.from(key, 'hex'));
};
// Today in Rwanda (UTC+2), as YYYY-MM-DD.
const kigaliToday = () => new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 10);

export function createApp(db: any, setupCode: string, today: () => string = kigaliToday) {
  const sessions = new Map<string, { id: number; until: number }>();
  const fails = new Map<string, { n: number; until: number }>();
  const all = async (sql: string, p: unknown[] = [], on = db) => (await on.query(sql, p)).rows as any[];
  const one = async (sql: string, p: unknown[] = [], on = db) => (await all(sql, p, on))[0];

  const token = (req: IncomingMessage) => /sid=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
  async function userOf(req: IncomingMessage): Promise<User | undefined> {
    const s = sessions.get(token(req));
    if (!s || s.until < Date.now()) return;
    return one(`select u.id, u.role, u.group_id as "groupId", u.member_id as "memberId", m.name
      from users u join members m on m.id = u.member_id where u.id = $1`, [s.id]);
  }
  const may = (u: User, a: Action, memberId?: number) => can(u, a, { groupId: u.groupId, memberId });
  const group = (id: number, on = db) =>
    one('select interest_rate r, cycle_start::text s, share_value v, start_shares n from groups where id = $1', [id], on);

  const person = async (u: User, memberId: unknown, on = db) => {
    const p = await one(`select m.id, u.role from members m join users u on u.member_id = m.id
      where m.id = $1 and m.group_id = $2`, [whole(memberId), u.groupId], on);
    need(p, 'Member not found', 404);
    return p as { id: number; role: Role };
  };
  // Nobody checks or records their own money, except the manager approving.
  const mayRecord = (u: User, p: { id: number; role: Role }) =>
    p.id !== u.memberId && (u.role === 'treasurer' || (u.role === 'manager' && p.role === 'treasurer'));
  const mayReview = (u: User, p: { id: number; role: Role }) =>
    may(u, 'reviewLoan', p.id) && (u.role === 'treasurer' || p.role === 'treasurer');

  const loanOf = async (u: User, id: unknown, on = db) => {
    const l = await one(`select l.id, l.member_id, l.amount, l.interest_rate, l.months, l.status,
      l.start_date::text as start_date, l.over_limit from loans l join members m on m.id = l.member_id
      where l.id = $1 and m.group_id = $2`, [whole(id), u.groupId], on);
    need(l, 'Loan not found', 404);
    return l;
  };

  async function stmt(l: any, on = db) {
    const pays = (await all(`select paid_on::text as date, charges, interest, principal from repayments
      where loan_id = $1 and voided_at is null order by paid_on, id`, [l.id], on))
      .map(p => ({ date: p.date, charges: Number(p.charges), interest: Number(p.interest), principal: Number(p.principal) }));
    const extra = await one('select coalesce(sum(amount),0) c from charges where loan_id = $1 and approved', [l.id], on);
    return statement(
      { amount: Number(l.amount), rate: Number(l.interest_rate), months: l.months, startDate: l.start_date ?? today() },
      Number(extra.c), pays, today());
  }

  const savingsOf = async (id: number, on = db) => {
    const r = await one(`select coalesce((select sum(amount) from savings where member_id = $1 and voided_at is null), 0)
      - coalesce((select sum(amount) from deductions where member_id = $1), 0) as v`, [id], on);
    return Number(r.v);
  };
  // Savings not locked by an open loan. A person loses room to guarantee as more is locked.
  const freeOf = async (id: number, on = db) => {
    const r = await one(`select coalesce(sum(p.amount), 0) v from pledges p join loans l on l.id = p.loan_id
      where p.member_id = $1 and l.status = 'approved'`, [id], on);
    return Math.max(0, (await savingsOf(id, on)) - Number(r.v));
  };
  const allAgreed = async (loanId: number, on = db) =>
    Number((await one(`select count(*) c from guarantees where loan_id = $1 and status = 'agreed'`, [loanId], on)).c) === 2;

  // Savings are saved in whole shares, so shares never disagree with the money.
  const shareAmount = async (groupId: number, v: unknown, on = db) => {
    const amount = whole(v);
    const sv = Number((await group(groupId, on)).v);
    if (sv > 0) {
      need(amount % sv === 0,
        `Save whole shares. One share is RWF ${sv.toLocaleString('en')}, so try RWF ${(sv * 10).toLocaleString('en')} for 10 shares.`, 400);
    }
    return amount;
  };
  const savingOf = async (u: User, id: unknown, on = db) => {
    const r = await one(`select s.id, s.member_id, s.amount, s.paid_on::text as date from savings s
      join members m on m.id = s.member_id where s.id = $1 and m.group_id = $2 and s.voided_at is null`, [whole(id), u.groupId], on);
    need(r, 'Saving not found', 404);
    need(r.member_id !== u.memberId, 'Nobody changes their own savings');
    return { ...r, amount: Number(r.amount) };
  };
  // Savings locked for an open loan cannot be taken away by a correction.
  const keepsLocked = async (memberId: number, newTotal: number, on: any) => {
    const r = await one(`select coalesce(sum(p.amount), 0) v from pledges p join loans l on l.id = p.loan_id
      where p.member_id = $1 and l.status = 'approved'`, [memberId], on);
    need(newTotal >= Number(r.v), `This would take savings below RWF ${Number(r.v).toLocaleString('en')}, which is locked for a loan`, 400);
  };

  // Shares a member saves in a month: the last change set from that month on, else the shares chosen
  // at registration plus any added before. Changes always start from the next month.
  const planOf = async (memberId: number, on = db) => {
    const mem = await one('select shares from members where id = $1', [memberId], on);
    const buys = (await all(`select shares, to_char(bought_on, 'YYYY-MM-DD') d from share_buys where member_id = $1`, [memberId], on))
      .map(r => ({ from: addMonths(r.d as string, 1).slice(0, 7), n: Number(r.shares) }));
    const changes = (await all('select shares, from_month f from share_changes where member_id = $1 order by from_month, id', [memberId], on))
      .map(r => ({ from: r.f as string, n: Number(r.shares) }));
    return (month: string) => {
      const c = changes.filter(x => x.from <= month).pop();
      return c ? c.n : Number(mem?.shares ?? 0) + buys.filter(x => x.from <= month).reduce((a, x) => a + x.n, 0);
    };
  };

  // Full shares due each month, and what is owed or fined so far in this cycle.
  const duesOf = async (g: any, memberId: number, on = db) => {
    const info = cycleInfo(g.s, today());
    const sv = Number(g.v);
    const mem = await one('select joined_on::text j, shares from members where id = $1', [memberId], on);
    const own = Number(mem?.shares ?? 0);
    if (!info.started || sv * own <= 0) return null;
    const sharesIn = await planOf(memberId, on);
    const from = (mem?.j && mem.j > info.thisStart ? mem.j : info.thisStart).slice(0, 7);
    const list = async (table: string) => (await all(`select to_char(paid_on, 'YYYY-MM-DD') date, amount from ${table}
      where member_id = $1 and paid_on >= $2 ${table === 'savings' ? 'and voided_at is null' : ''} order by paid_on, id`,
      [memberId, from + '-01'], on)).map(r => ({ date: r.date as string, amount: Number(r.amount) }));
    const now = sharesIn(today().slice(0, 7));
    return { shares: now, monthly: sv * now, ...monthlyDues({
      monthly: month => sv * sharesIn(month), from, today: today(), saved: await list('savings'), fines: await list('penalty_payments'),
    }) };
  };

  // What the borrower and 2 guarantors can cover together (their free savings).
  const poolOf = async (u: User, g1: number, g2: number, on = db) => {
    need(g1 !== g2 && g1 !== u.memberId && g2 !== u.memberId, 'Pick 2 different guarantors, not yourself', 400);
    for (const id of [g1, g2]) {
      need(await one('select 1 from members where id = $1 and group_id = $2', [id, u.groupId], on), 'Member not found', 404);
    }
    return (await freeOf(u.memberId, on)) + (await freeOf(g1, on)) + (await freeOf(g2, on));
  };

  // Take money from savings for a loan, as a payment.
  async function seize(tx: any, l: any, memberId: number, amount: number) {
    const s = await stmt(l, tx);
    const amt = Math.min(amount, s.total);
    if (amt <= 0) return;
    const a = allocateRepayment(amt, { charges: s.charges, interest: s.interest + s.capitalized, principal: s.principal });
    await tx.query('insert into deductions (loan_id, member_id, amount, taken_on) values ($1,$2,$3,$4)',
      [l.id, memberId, amt, today()]);
    await tx.query(`insert into repayments (loan_id, amount, charges, interest, principal, excess, paid_on, source)
      values ($1,$2,$3,$4,$5,$6,$7,'savings')`, [l.id, amt, a.charges, a.interest, a.principal, a.excess, today()]);
    await tx.query('update pledges set amount = amount - $1 where loan_id = $2 and member_id = $3', [amt, l.id, memberId]);
    if (amt === s.total) await tx.query(`update loans set status = 'paid' where id = $1`, [l.id]);
  }

  // Loan past its end date and not paid: take the borrower's locked savings first, then the guarantors'.
  async function settleOverdue() {
    for (const { id } of await all(`select id from loans where status = 'approved'`)) {
      await db.transaction(async (tx: any) => {
        const l = await one(`select id, member_id, amount, interest_rate, months, status, start_date::text as start_date
          from loans where id = $1`, [id], tx);
        if (!l || l.status !== 'approved') return;
        const s = await stmt(l, tx);
        if (!s.overdue) return;
        const pl = await all('select member_id, role, amount from pledges where loan_id = $1 order by member_id', [id], tx);
        const own = pl.find(p => p.role === 'borrower');
        const gs = pl.filter(p => p.role === 'guarantor');
        const first = Math.min(Number(own?.amount ?? 0), s.total);
        const [t1, t2] = splitCharge(s.total - first, Number(gs[0]?.amount ?? 0), Number(gs[1]?.amount ?? 0));
        if (own && first > 0) await seize(tx, l, own.member_id, first);
        if (gs[0] && t1 > 0) await seize(tx, l, gs[0].member_id, t1);
        if (gs[1] && t2 > 0) await seize(tx, l, gs[1].member_id, t2);
      });
    }
  }

  async function state(u: User) {
    const g = await group(u.groupId);
    const info = cycleInfo(g.s, today());
    const scope = u.role === 'member' ? 'm.id = $2' : '$2::int > 0';
    const args = [u.groupId, u.memberId];
    const members = await all(`select m.id, m.name, m.phone, u.role,
      coalesce((select sum(amount) from savings s where s.member_id = m.id and s.voided_at is null), 0)
      - coalesce((select sum(amount) from deductions d where d.member_id = m.id), 0) savings
      from members m join users u on u.member_id = m.id
      where m.group_id = $1 and ${scope} order by m.name`, args);
    const loans = await all(`select l.id, l.member_id, l.amount, l.interest_rate, l.months, l.status,
      l.start_date::text as start_date, l.over_limit, l.limit_amount, l.limit_reason, m.name, u.role
      from loans l join members m on m.id = l.member_id
      join users u on u.member_id = m.id where m.group_id = $1 and ${scope} order by l.id desc`, args);
    for (const l of loans) {
      const p = { id: l.member_id, role: l.role as Role };
      l.amount = Number(l.amount);
      l.interest_rate = Number(l.interest_rate);
      l.limit_amount = l.limit_amount == null ? null : Number(l.limit_amount);
      l.left = l.status === 'paid' ? 0 : null;
      if (l.status === 'approved') {
        const s = await stmt(l);
        Object.assign(l, {
          left: s.total, monthInterest: s.interest, capitalized: s.capitalized, principalLeft: s.principal,
          dueDate: s.dueDate, endDate: s.endDate, overdue: s.overdue,
        });
      }
      l.charges = (await all('select id, amount, reason, approved from charges where loan_id = $1 order by id', [l.id]))
        .map(c => ({ ...c, amount: Number(c.amount) }));
      l.guarantors = await all(`select g.member_id, m.name, g.status from guarantees g
        join members m on m.id = g.member_id where g.loan_id = $1 order by g.member_id`, [l.id]);
      l.locked = (await all(`select m.name, p.amount from pledges p join members m on m.id = p.member_id
        where p.loan_id = $1 and p.amount > 0 order by p.member_id`, [l.id])).map(x => ({ ...x, amount: Number(x.amount) }));
      l.taken = (await all(`select m.name, d.amount, d.taken_on::text as date from deductions d
        join members m on m.id = d.member_id where d.loan_id = $1 order by d.id`, [l.id])).map(x => ({ ...x, amount: Number(x.amount) }));
      const agreed = l.guarantors.filter((x: any) => x.status === 'agreed').length === 2;
      l.actions = [];
      if (l.status === 'pending' && agreed && mayReview(u, p)) l.actions.push('review', 'reject');
      if (l.status === 'reviewed' && may(u, 'approveLoan', p.id)) l.actions.push('approve', 'reject');
      if (l.status === 'approved' && mayRecord(u, p)) l.actions.push('repay', 'charge');
      if (may(u, 'approveCharge', p.id)) l.actions.push('approveCharge');
    }
    // Shares: full shares each month, penalty when late, and the return shared by savings.
    const sv = Number(g.v);
    for (const m of members) m.dues = await duesOf(g, m.id);
    // The manager sees the latest saving entries so a wrong one can be corrected.
    if (u.role === 'manager') {
      for (const m of members) {
        m.entries = (await all(`select id, amount, paid_on::text as date from savings
          where member_id = $1 and voided_at is null order by id desc limit 5`, [m.id]))
          .map(e => ({ id: e.id, amount: Number(e.amount), date: e.date }));
      }
    }
    const tot = await one(`select coalesce((select sum(s.amount) from savings s join members m on m.id = s.member_id
        where m.group_id = $1 and s.voided_at is null), 0)
      - coalesce((select sum(d.amount) from deductions d join members m on m.id = d.member_id where m.group_id = $1), 0) v`, [u.groupId]);
    const interest = await one(`select coalesce(sum(r.interest), 0) v from repayments r join loans l on l.id = r.loan_id
      join members m on m.id = l.member_id where m.group_id = $1 and r.voided_at is null and r.paid_on >= $2`, [u.groupId, info.thisStart]);
    const fined = await one(`select coalesce(sum(p.amount), 0) v from penalty_payments p join members m on m.id = p.member_id
      where m.group_id = $1 and p.paid_on >= $2`, [u.groupId, info.thisStart]);
    const pool = Number(interest.v) + Number(fined.v), total = Number(tot.v);
    const people = await all('select id, name from members where group_id = $1 and id <> $2 order by name', args);
    const asks = (await all(`select l.id as loan_id, m.name, l.amount, l.months from guarantees g
      join loans l on l.id = g.loan_id join members m on m.id = l.member_id
      where g.member_id = $1 and g.status = 'asked' and l.status = 'pending'`, [u.memberId]))
      .map(a => ({ ...a, amount: Number(a.amount) }));
    return {
      user: u,
      me: { savings: await savingsOf(u.memberId), free: await freeOf(u.memberId) },
      people,
      asks,
      cycle: { start: g.s, month: info.month, maxMonths: info.maxMonths, nextStart: info.nextStart },
      group: { shareValue: sv, startShares: g.n, monthly: sv * g.n, pool, totalSavings: total, groupShares: toShares(total, sv).shares },
      members: members.map(m => {
        const mine = Number(m.savings);
        return { ...m, savings: mine, shares: m.dues ? m.dues.shares : 0, back: returnShare(pool, mine, total),
          held: toShares(mine, sv).shares, percent: total > 0 ? Math.round((mine * 1000) / total) / 10 : 0,
          record: mayRecord(u, { id: m.id, role: m.role }) };
      }),
      loans,
    };
  }

  async function addPerson(on: any, groupId: number, b: any, role: Role, shares: number, joined: string | null = null) {
    const phone = text(b.phone, 'a phone number');
    const m = await one('insert into members (group_id, name, phone, joined_on, shares) values ($1, $2, $3, $4, $5) returning id',
      [groupId, text(b.name, 'a name'), phone, joined, shares], on);
    await on.query('insert into users (group_id, member_id, phone, password_hash, role) values ($1,$2,$3,$4,$5)',
      [groupId, m.id, phone, hash(b.password), role]);
    return m.id as number;
  }

  const posts: Record<string, (u: User, b: any) => Promise<unknown>> = {
    // The manager or treasurer records a member with the shares that member chose. They save the same every month.
    async members(u, b) {
      need(may(u, 'addMember') || u.role === 'treasurer');
      const role = u.role === 'treasurer' ? 'member' : b.role;
      need(['member', 'treasurer'].includes(role), 'Pick a role', 400);
      const g = await group(u.groupId);
      need(Number(g.v) > 0, 'Set the value of a share first', 400);
      const shares = whole(b.shares, 1000);
      const opening = Number(g.v) * shares;
      await db.transaction(async (tx: any) => {
        const id = await addPerson(tx, u.groupId, b, role, shares, today());
        await tx.query('insert into savings (member_id, amount, paid_on) values ($1, $2, $3)', [id, opening, today()]);
      });
    },
    async shares(u, b) {
      need(u.role === 'manager');
      const g = await group(u.groupId);
      const n = b.startShares == null ? g.n : whole(b.startShares, 1000);
      const others = Number((await one('select count(*) c from members where group_id = $1', [u.groupId])).c) > 1;
      need(!(g.n > 0 && others) || n === g.n, 'Starting shares cannot change after members are recorded', 400);
      await db.query('update groups set share_value = $1, start_shares = $2 where id = $3', [whole(b.value), n, u.groupId]);
    },
    // A member takes more shares: the monthly saving and the penalty follow them from the next month.
    async moreShares(u, b) {
      const p = await person(u, b.memberId);
      need(mayRecord(u, p));
      need(Number((await group(u.groupId)).v) > 0, 'Set the value of a share first', 400);
      const next = addMonths(today(), 1).slice(0, 7);
      const now = (await planOf(p.id))(next);
      await db.query('insert into share_changes (member_id, shares, from_month) values ($1, $2, $3)', [p.id, now + whole(b.shares, 1000), next]);
    },
    // The manager sets how many shares a member saves every month, from next month.
    async setShares(u, b) {
      need(u.role === 'manager');
      const p = await person(u, b.memberId);
      need(p.id !== u.memberId, 'Nobody changes their own shares');
      need(Number((await group(u.groupId)).v) > 0, 'Set the value of a share first', 400);
      await db.query('insert into share_changes (member_id, shares, from_month) values ($1, $2, $3)',
        [p.id, whole(b.shares, 1000), addMonths(today(), 1).slice(0, 7)]);
    },
    async penaltyPaid(u, b) {
      const p = await person(u, b.memberId);
      need(mayRecord(u, p));
      const d = await duesOf(await group(u.groupId), p.id);
      const amount = whole(b.amount);
      need(d && amount <= d.penalty, `Too much. Penalty left: RWF ${d ? d.penalty : 0}`, 400);
      await db.query('insert into penalty_payments (member_id, amount, paid_on) values ($1, $2, $3)', [p.id, amount, today()]);
    },
    async cycle(u, b) {
      need(u.role === 'manager');
      await db.query('update groups set cycle_start = $1 where id = $2', [dateText(b.start), u.groupId]);
    },
    async password(u, b) {
      const row = await one('select password_hash h from users where id = $1', [u.id]);
      need(matches(b.old, row.h), 'Old password is wrong', 400);
      await db.query('update users set password_hash = $1 where id = $2', [hash(b.password), u.id]);
    },
    async savings(u, b) {
      need(mayRecord(u, await person(u, b.memberId)));
      const amount = await shareAmount(u.groupId, b.amount);
      await db.query('insert into savings (member_id, amount, paid_on) values ($1, $2, $3)',
        [whole(b.memberId), amount, today()]);
    },
    // The manager corrects a saving that was entered wrong. The old entry is voided and the new one
    // takes its place on the same day, so the penalty and the return are worked out again.
    async editSaving(u, b) {
      need(u.role === 'manager');
      await db.transaction(async (tx: any) => {
        const old = await savingOf(u, b.savingId, tx);
        const amount = await shareAmount(u.groupId, b.amount, tx);
        need(amount !== old.amount, 'This is the same amount', 400);
        await keepsLocked(old.member_id, (await savingsOf(old.member_id, tx)) - old.amount + amount, tx);
        await tx.query('update savings set voided_at = now() where id = $1', [old.id]);
        await tx.query('insert into savings (member_id, amount, paid_on) values ($1, $2, $3)', [old.member_id, amount, old.date]);
      });
    },
    async voidSaving(u, b) {
      need(u.role === 'manager');
      await db.transaction(async (tx: any) => {
        const old = await savingOf(u, b.savingId, tx);
        await keepsLocked(old.member_id, (await savingsOf(old.member_id, tx)) - old.amount, tx);
        await tx.query('update savings set voided_at = now() where id = $1', [old.id]);
      });
    },
    async loans(u, b) {
      need(may(u, 'requestLoan', u.memberId));
      const g = await group(u.groupId);
      const info = cycleInfo(g.s, today());
      const months = whole(b.months, 60);
      need(months <= info.maxMonths,
        info.maxMonths ? `You can ask up to ${info.maxMonths} months now` : `Loans are closed until ${info.nextStart}`, 400);
      const amount = whole(b.amount);
      const g1 = whole(b.g1), g2 = whole(b.g2);
      need(g1 !== g2 && g1 !== u.memberId && g2 !== u.memberId, 'Pick 2 different guarantors, not yourself', 400);
      await db.transaction(async (tx: any) => {
        for (const id of [g1, g2]) {
          need(await one('select 1 from members where id = $1 and group_id = $2', [id, u.groupId], tx), 'Member not found', 404);
        }
        const pool = await poolOf(u, g1, g2, tx);
        const over = amount > pool;
        const reason = String(b.reason ?? '').trim();
        need(reason.length <= 100, 'Reason is too long (100 letters at most)', 400);
        need(!over || reason,
          `Too much. You and your guarantors can cover up to RWF ${pool}. To ask for more, write a reason. The treasurer checks it and the manager decides.`, 400);
        const l = await one(`insert into loans (member_id, amount, interest_rate, interest_type, months, over_limit, limit_amount, limit_reason)
          values ($1, $2, $3, 'reducing', $4, $5, $6, $7) returning id`,
          [u.memberId, amount, g.r, months, over, pool, over ? reason : null], tx);
        for (const id of [g1, g2]) await tx.query('insert into guarantees (loan_id, member_id) values ($1, $2)', [l.id, id]);
      });
    },
    async agree(u, b) {
      const loanId = whole(b.loanId);
      await db.transaction(async (tx: any) => {
        const g = await one(`select g.status, l.status as loan from guarantees g join loans l on l.id = g.loan_id
          where g.loan_id = $1 and g.member_id = $2`, [loanId, u.memberId], tx);
        need(g && g.status === 'asked' && g.loan === 'pending');
        need((await freeOf(u.memberId, tx)) > 0, 'You have no free savings to guarantee with', 400);
        await tx.query(`update guarantees set status = 'agreed', decided_on = $3 where loan_id = $1 and member_id = $2`,
          [loanId, u.memberId, today()]);
      });
    },
    async decline(u, b) {
      const loanId = whole(b.loanId);
      await db.transaction(async (tx: any) => {
        const g = await one(`select g.status, l.status as loan from guarantees g join loans l on l.id = g.loan_id
          where g.loan_id = $1 and g.member_id = $2`, [loanId, u.memberId], tx);
        need(g && g.status === 'asked' && g.loan === 'pending');
        await tx.query(`update guarantees set status = 'declined', decided_on = $3 where loan_id = $1 and member_id = $2`,
          [loanId, u.memberId, today()]);
        await tx.query(`update loans set status = 'rejected' where id = $1`, [loanId]);
      });
    },
    async review(u, b) {
      const l = await loanOf(u, b.loanId);
      need(l.status === 'pending' && mayReview(u, await person(u, l.member_id)));
      need(await allAgreed(l.id), 'Both guarantors must agree first', 400);
      await db.query(`update loans set status = 'reviewed', reviewed_by = $1 where id = $2`, [u.id, l.id]);
    },
    async approve(u, b) {
      await db.transaction(async (tx: any) => {
        const l = await loanOf(u, b.loanId, tx);
        need(l.status === 'reviewed' && may(u, 'approveLoan', l.member_id));
        const max = cycleInfo((await group(u.groupId, tx)).s, today()).maxMonths;
        need(l.months <= max, `Too long for this month. Most allowed now: ${max} months. Reject it and ask again.`, 400);
        const gs = await all(`select member_id from guarantees where loan_id = $1 and status = 'agreed' order by member_id`, [l.id], tx);
        need(gs.length === 2, 'Both guarantors must agree first', 400);
        const ids = [Number(l.member_id), gs[0].member_id, gs[1].member_id];
        const free: number[] = [];
        for (const id of ids) free.push(await freeOf(id, tx));
        // Above the limit only when the borrower asked for it. The manager judges and may break the rule.
        need(l.over_limit || Number(l.amount) <= free.reduce((a, c) => a + c, 0), 'Savings no longer cover this loan. Reject it.', 400);
        const shares = lockShares(Number(l.amount), free);
        for (let i = 0; i < 3; i++) {
          await tx.query('insert into pledges (loan_id, member_id, role, amount) values ($1,$2,$3,$4)',
            [l.id, ids[i], i === 0 ? 'borrower' : 'guarantor', shares[i]]);
        }
        await tx.query(`update loans set status = 'approved', approved_by = $1, start_date = $2 where id = $3`,
          [u.id, today(), l.id]);
      });
    },
    async reject(u, b) {
      const l = await loanOf(u, b.loanId);
      const p = await person(u, l.member_id);
      need((l.status === 'pending' && mayReview(u, p)) || (l.status === 'reviewed' && may(u, 'approveLoan', p.id)));
      await db.query(`update loans set status = 'rejected' where id = $1`, [l.id]);
    },
    async charge(u, b) {
      const l = await loanOf(u, b.loanId);
      need(l.status === 'approved' && mayRecord(u, await person(u, l.member_id)));
      await db.query('insert into charges (loan_id, amount, reason) values ($1, $2, $3)',
        [l.id, whole(b.amount), text(b.reason, 'a reason')]);
    },
    async approveCharge(u, b) {
      const c = await one('select * from charges where id = $1', [whole(b.chargeId)]);
      need(c, 'Charge not found', 404);
      const l = await loanOf(u, c.loan_id);
      need(l.status === 'approved' && may(u, 'approveCharge', l.member_id));
      await db.query('update charges set approved = true where id = $1', [c.id]);
    },
    async repay(u, b) {
      await db.transaction(async (tx: any) => {
        const l = await loanOf(u, b.loanId, tx);
        need(l.status === 'approved' && mayRecord(u, await person(u, l.member_id, tx)));
        const s = await stmt(l, tx);
        const amount = whole(b.amount);
        need(amount <= s.total, `Too much. Left to pay: RWF ${s.total}`, 400);
        const a = allocateRepayment(amount, {
          charges: s.charges, interest: s.interest + s.capitalized, principal: s.principal,
        });
        await tx.query(`insert into repayments (loan_id, amount, charges, interest, principal, excess, paid_on)
          values ($1,$2,$3,$4,$5,$6,$7)`, [l.id, amount, a.charges, a.interest, a.principal, a.excess, today()]);
        if (amount === s.total) await tx.query(`update loans set status = 'paid' where id = $1`, [l.id]);
      });
    },
  };

  async function body(req: IncomingMessage) {
    need(req.headers['content-type'] === 'application/json', 'Bad request', 400);
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      need(raw.length < 10_000, 'Too big', 413);
    }
    try { return JSON.parse(raw || '{}') ?? {}; } catch { throw new Bad('Bad request'); }
  }

  setInterval(() => settleOverdue().catch(console.error), 3600_000).unref();

  return createServer(async (req, res) => {
    const send = (status: number, data: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
      res.end(JSON.stringify(data));
    };
    const signIn = (id: number) => {
      const sid = randomBytes(24).toString('hex');
      sessions.set(sid, { id, until: Date.now() + 8 * 3600_000 });
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      send(200, {}, { 'set-cookie': `sid=${sid}; HttpOnly; SameSite=Strict; Path=/${secure}` });
    };
    try {
      const asset = /^\/ui\/([a-z]+)\.js$/.exec(req.url ?? '');
      if (req.method === 'GET' && asset) {
        let code: Buffer;
        try { code = readFileSync(new URL(`./ui/${asset[1]}.js`, import.meta.url)); } catch { throw new Bad('Not found', 404); }
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(code);
      }
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(readFileSync(new URL('./index.html', import.meta.url)));
      }
      const path = (req.url ?? '').replace('/api/', '');
      if (req.method === 'GET' && path === 'state') {
        const u = await userOf(req);
        if (u) {
          await settleOverdue();
          return send(200, await state(u));
        }
        return send(200, { needsSetup: !(await one('select 1 from users limit 1')) });
      }
      need(req.method === 'POST', 'Not found', 404);
      const b = await body(req);
      if (path === 'setup') {
        need(b.code === setupCode, 'Wrong setup code');
        const rate = Number(b.rate);
        need(rate >= 0 && rate <= 100, 'Enter a rate from 0 to 100', 400);
        const start = dateText(b.start);
        const value = whole(b.value), startShares = whole(b.startShares, 1000);
        await db.transaction(async (tx: any) => {
          need(!(await one('select 1 from users limit 1', [], tx)), 'Already set up');
          const g = await one(`insert into groups (name, interest_rate, interest_type, cycle_start, share_value, start_shares)
            values ($1, $2, 'reducing', $3, $4, $5) returning id`, [text(b.group, 'a group name'), rate, start, value, startShares], tx);
          await addPerson(tx, g.id, b, 'manager', startShares);
        });
        return send(200, {});
      }
      if (path === 'login') {
        const phone = String(b.phone ?? '').trim();
        const f = fails.get(phone);
        need(!f || f.n < 5 || f.until < Date.now(), 'Too many tries. Wait 15 minutes.', 429);
        const row = await one('select id, password_hash h from users where phone = $1', [phone]);
        if (!row || !matches(b.password, row.h)) {
          fails.set(phone, { n: f && f.until > Date.now() ? f.n + 1 : 1, until: Date.now() + 900_000 });
          throw new Bad('Wrong phone or password', 401);
        }
        fails.delete(phone);
        return signIn(row.id);
      }
      if (path === 'logout') {
        sessions.delete(token(req));
        return send(200, {});
      }
      const u = await userOf(req);
      need(u, 'Please log in', 401);
      if (path === 'limit') {
        need(may(u!, 'requestLoan', u!.memberId));
        return send(200, { limit: await poolOf(u!, whole(b.g1), whole(b.g2)) });
      }
      need(Object.hasOwn(posts, path), 'Not found', 404);
      await posts[path](u!, b);
      send(200, {});
    } catch (e: any) {
      if (e instanceof Bad) return send(e.status, { error: e.message });
      if (e?.code === '23505') return send(400, { error: 'Phone already used' });
      console.error(e);
      send(500, { error: 'Something failed' });
    }
  });
}
IKI_EOF
cat > packages/app/src/index.html <<'IKI_EOF'
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ikimina Pro</title>
<style>
/* ArcGIS Pro theme: Esri brush values */
:root { --bg:#F7F8F8; --card:#FFFFFF; --ink:#4A4A4A; --soft:#6A6A6A; --line:#B5B5B5; --main:#007AC2; --on:#FFFFFF; color-scheme:light }
@media (prefers-color-scheme: dark) { :root { --bg:#333333; --card:#242424; --ink:#D1D1D1; --soft:#9E9E9E; --line:#4A4A4A; --main:#2493F2; --on:#242424; color-scheme:dark } }
[hidden] { display:none !important }
body { margin:0 auto; max-width:62rem; padding:1rem; background:var(--bg); color:var(--ink); font:16px/1.5 system-ui, sans-serif }
#top { display:flex; align-items:center; gap:.6rem }
h1 { color:var(--main); margin:.2rem 0 1rem } h2 { font-size:1.1rem; margin:1.6rem 0 .5rem }
#menu { display:none; margin:0 0 .8rem }
#shell { display:grid; grid-template-columns:13rem minmax(0, 1fr); gap:1rem }
#side { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:.5rem; align-self:start }
#side button { display:block; width:100%; text-align:left; background:transparent; color:var(--ink); margin:.1rem 0 }
#side button.on { background:var(--main); color:var(--on) } #side button.out { color:var(--soft) }
#app { max-width:36rem }
.cards { display:grid; grid-template-columns:repeat(auto-fit, minmax(9.5rem, 1fr)); gap:.5rem }
.box { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:.8rem; margin:.5rem 0 }
.cards .box { margin:0 }
.sum { font-size:1.6rem; font-weight:700 } .soft { color:var(--soft) }
input, select, button { font:inherit; box-sizing:border-box; padding:.6rem; border-radius:6px; border:1px solid var(--line); background:var(--card); color:var(--ink) }
input, select { width:100%; margin:.25rem 0 }
button { background:var(--main); color:var(--on); border:0; margin:.25rem .4rem .25rem 0 }
label { display:block } #msg { color:var(--main); font-weight:700; min-height:1.5rem }
@media (max-width: 800px) {
  #menu { display:inline-block } #shell { display:block }
  #side { display:none; margin-bottom:.8rem } #side.open { display:block }
}
</style>
<div id="top"><h1>Ikimina Pro</h1></div>
<button id="menu" aria-label="Menu" hidden>&#9776; Menu</button>
<p id="msg" role="status"></p>
<div id="shell"><nav id="side" hidden></nav><main id="app"></main></div>
<script src="/ui/core.js"></script>
<script src="/ui/helpers.js"></script>
<script src="/ui/dashboard.js"></script>
<script src="/ui/members.js"></script>
<script src="/ui/loans.js"></script>
<script src="/ui/settings.js"></script>
<script src="/ui/main.js"></script>
</html>
IKI_EOF
mkdir -p packages/app/src/ui
cat > packages/app/src/ui/core.js <<'IKI_EOF'
// Shared basics: page elements, money format, element builder, posting data, forms.
const app = document.querySelector('#app'), msg = document.querySelector('#msg');

const rwf = n => 'RWF ' + Number(n).toLocaleString('en');

function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(Boolean));
  return e;
}

async function post(path, data) {
  msg.textContent = '';
  const r = await fetch('/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const out = await r.json();
  if (!r.ok) { msg.textContent = out.error; return false; }
  await load();
  msg.textContent = 'Done';
  return true;
}

function form(path, fields, label, extra = {}) {
  const inputs = fields.map(([name, hint, type = 'text', options = []]) => {
    if (type === 'select') {
      return el('select', { name, required: true, ariaLabel: hint },
        el('option', { value: '', textContent: hint }),
        ...options.map(o => el('option', { value: o.id, textContent: o.name })));
    }
    const input = el('input', { name, placeholder: hint, type, required: true, ariaLabel: hint });
    return type === 'date' ? el('label', { className: 'soft' }, hint, input) : input;
  });
  return el('form', { onsubmit: e => {
    e.preventDefault();
    post(path, { ...extra, ...Object.fromEntries(new FormData(e.target)) });
  } }, ...inputs, el('button', {}, label));
}
IKI_EOF
cat > packages/app/src/ui/helpers.js <<'IKI_EOF'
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
IKI_EOF
cat > packages/app/src/ui/dashboard.js <<'IKI_EOF'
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
IKI_EOF
cat > packages/app/src/ui/members.js <<'IKI_EOF'
// Members page: each member's savings, shares, penalty, and recording a new member.
function memberCard(s, m) {
  const u = s.user;
  return el('div', { className: 'box' }, el('div', {}, `${m.name}, ${m.phone}`),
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
IKI_EOF
cat > packages/app/src/ui/loans.js <<'IKI_EOF'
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
IKI_EOF
cat > packages/app/src/ui/settings.js <<'IKI_EOF'
// Settings page: share value and cycle start (manager), and password (everyone).
function pageSettings(s) {
  const parts = [];
  if (s.user.role === 'manager') {
    const cf = form('cycle', [['start', 'Cycle start date', 'date']], 'Save start date');
    cf.elements.start.value = s.cycle.start;
    const sf = form('shares', [['value', 'Value of one share (RWF)', 'number']], 'Save share');
    sf.elements.value.value = s.group.shareValue || '';
    parts.push(el('h2', {}, 'Share'), sf, el('h2', {}, 'Cycle start'),
      el('p', { className: 'soft' }, 'The first month of the 12-month cycle.'), cf);
  }
  parts.push(el('h2', {}, 'Change password'),
    form('password', [['old', 'Old password', 'password'], ['password', 'New password (8+)', 'password']], 'Change password'));
  return parts;
}
IKI_EOF
cat > packages/app/src/ui/main.js <<'IKI_EOF'
// Menu, page switching, login and first setup.
let S = null;
const side = document.querySelector('#side'), menu = document.querySelector('#menu');
const PAGES = [
  { id: 'dashboard', label: () => 'Dashboard', render: pageDashboard },
  { id: 'members', label: u => (u.role === 'member' ? 'My savings' : 'Members'), render: pageMembers },
  { id: 'loans', label: () => 'Loans', render: pageLoans },
  { id: 'settings', label: () => 'Settings', render: pageSettings },
];
const here = () => (location.hash || '#dashboard').slice(1);
menu.onclick = () => side.classList.toggle('open');
window.onhashchange = () => { if (S && S.user) draw(); };

function draw() {
  side.classList.remove('open');
  if (S.needsSetup || !S.user) {
    side.hidden = menu.hidden = true;
    return app.replaceChildren(...(S.needsSetup
      ? [el('h2', {}, 'Set up your group'),
        form('setup', [['code', 'Setup code from terminal'], ['group', 'Group name'], ['rate', 'Interest % a month', 'number'],
          ['value', 'Value of one share (RWF)', 'number'], ['startShares', 'Manager shares per month', 'number'],
          ['start', 'Ikimina start date', 'date'],
          ['name', 'Manager name'], ['phone', 'Manager phone', 'tel'], ['password', 'Password (8+)', 'password']], 'Create group')]
      : [el('h2', {}, 'Log in'),
        form('login', [['phone', 'Phone', 'tel'], ['password', 'Password', 'password']], 'Log in')]));
  }
  side.hidden = menu.hidden = false;
  const u = S.user, page = PAGES.find(p => p.id === here()) || PAGES[0];
  side.replaceChildren(
    el('p', { className: 'soft' }, `${u.name} (${u.role})`),
    ...PAGES.map(p => el('button', { className: p.id === page.id ? 'on' : '', onclick: () => { location.hash = p.id; } }, p.label(u))),
    el('button', { className: 'out', onclick: () => post('logout', {}) }, 'Log out'));
  app.replaceChildren(el('h2', {}, page.label(u)), ...page.render(S));
}
async function load() {
  S = await (await fetch('/api/state')).json();
  draw();
}
load();
IKI_EOF
cat > packages/app/src/app.test.ts <<'IKI_EOF'
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';
import { createApp, migrate } from './app';

test('guarantors, monthly interest, compounding, and charging guarantors', async () => {
  const db = new PGlite();
  await migrate(db);
  let now = '2026-03-10';
  const server = createApp(db, 'code', () => now);
  await new Promise<void>(done => server.listen(0, done));
  const url = `http://localhost:${(server.address() as any).port}/api/`;
  const call = async (path: string, data?: object, cookie = '') => {
    const r = await fetch(url + path, {
      method: data ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', cookie },
      body: data && JSON.stringify(data),
    });
    return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '', body: await r.json() as any };
  };
  const password = 'password1';
  await call('setup', { code: 'code', group: 'A', rate: 2, value: 1000, startShares: 1, start: '2026-03-01', name: 'Manager', phone: '1', password });
  const login = async (phone: string) => (await call('login', { phone, password })).cookie;
  const boss = await login('1');
  await call('members', { name: 'Treasurer', phone: '2', shares: 1, password, role: 'treasurer' }, boss);
  await call('members', { name: 'Borrower', phone: '3', shares: 1, password, role: 'member' }, boss);
  await call('members', { name: 'Guarantor One', phone: '4', shares: 1, password, role: 'member' }, boss);
  await call('members', { name: 'Guarantor Two', phone: '5', shares: 1, password, role: 'member' }, boss);
  const cash = await login('2');
  const me = await login('3');
  const g1 = await login('4');
  const g2 = await login('5');
  // each person also has 1,000 of opening shares, so savings are 20,000 / 30,000 / 50,000
  // member ids: manager 1, treasurer 2, borrower 3, guarantors 4 and 5
  await call('savings', { memberId: 3, amount: 19000 }, cash);
  await call('savings', { memberId: 4, amount: 29000 }, cash);
  await call('savings', { memberId: 5, amount: 49000 }, cash);

  expect((await call('state', undefined, me)).body.members[0].dues).toMatchObject({ status: 'paid', deadline: '2026-03-30', owed: 0, penalty: 0 });
  expect((await call('members', { name: 'X', phone: '9', password, role: 'member', shares: 0 }, boss)).status).toBe(400);
  expect((await call('members', { name: 'Late Joiner', phone: '9', password, shares: 1 }, cash)).status).toBe(200);
  // a member takes more shares: monthly saving rises from the next month
  expect((await call('moreShares', { memberId: 2, shares: 1 }, cash)).status).toBe(403);
  expect((await call('moreShares', { memberId: 6, shares: 2 }, cash)).status).toBe(200);
  expect((await call('state', undefined, boss)).body.members.find((x: any) => x.id === 6).shares).toBe(1);
  expect((await call('state', undefined, me)).body.cycle.maxMonths).toBe(11);
  expect((await call('loans', { amount: 1000, months: 12, g1: 4, g2: 5 }, me)).status).toBe(400);
  expect((await call('loans', { amount: 1000, months: 3, g1: 4, g2: 4 }, me)).status).toBe(400);
  expect((await call('loans', { amount: 1000, months: 3, g1: 3, g2: 5 }, me)).status).toBe(400);
  expect((await call('loans', { amount: 100001, months: 3, g1: 4, g2: 5 }, me)).status).toBe(400);
  expect((await call('loans', { amount: 60000, months: 3, g1: 4, g2: 5 }, me)).status).toBe(200);

  expect((await call('state', undefined, g1)).body.asks).toHaveLength(1);
  expect((await call('review', { loanId: 1 }, cash)).status).toBe(400);
  expect((await call('agree', { loanId: 1 }, me)).status).toBe(403);
  expect((await call('agree', { loanId: 1 }, g1)).status).toBe(200);
  expect((await call('review', { loanId: 1 }, cash)).status).toBe(400);
  expect((await call('agree', { loanId: 1 }, g2)).status).toBe(200);
  expect((await call('approve', { loanId: 1 }, boss)).status).toBe(403);
  expect((await call('review', { loanId: 1 }, boss)).status).toBe(403);
  expect((await call('review', { loanId: 1 }, cash)).status).toBe(200);
  expect((await call('approve', { loanId: 1 }, boss)).status).toBe(200);

  // guarantors lose room: 12,000 of Guarantor One's 30,000 is now free
  expect((await call('state', undefined, g1)).body.me.free).toBe(12000);
  expect((await call('loans', { amount: 50000, months: 3, g1: 3, g2: 5 }, g1)).status).toBe(400);

  let loan = (await call('state', undefined, me)).body.loans[0];
  expect(loan.monthInterest).toBe(1200);
  expect((await call('repay', { loanId: 1, amount: 1000 }, me)).status).toBe(403);

  // not paid by the end date (10 June): charge borrower first, then guarantors
  now = '2026-06-11';
  loan = (await call('state', undefined, me)).body.loans[0];
  expect(loan.status).toBe('approved');
  expect(loan.left).toBe(4945);
  expect(loan.taken).toHaveLength(3);
  expect((await call('state', undefined, me)).body.me.savings).toBe(8000);
  expect((await call('state', undefined, g1)).body.me.savings).toBe(12000);
  expect((await call('state', undefined, g2)).body.me.savings).toBe(20000);

  expect((await call('repay', { loanId: 1, amount: 4945 }, cash)).status).toBe(200);
  expect((await call('state', undefined, me)).body.loans[0].status).toBe('paid');

  // above the limit: borrower sees the limit, gives a reason, treasurer checks, manager decides
  expect((await call('state', undefined, me)).body.members[0].dues.status).toBe('paid');
  const lj = (await call('state', undefined, boss)).body.members.find((x: any) => x.id === 6);
  expect(lj.shares).toBe(3);
  expect(lj.dues).toMatchObject({ monthly: 3000, owed: 9000, penalty: 458, status: 'late' });

  // the treasurer saved only the opening share: unpaid months get 5% a month, compounding
  const tr = (await call('state', undefined, boss)).body.members.find((x: any) => x.id === 2);
  expect(tr.dues).toMatchObject({ owed: 3000, penalty: 153, status: 'late' });
  expect((await call('penaltyPaid', { memberId: 2, amount: 154 }, boss)).status).toBe(400);
  expect((await call('penaltyPaid', { memberId: 2, amount: 153 }, cash)).status).toBe(403);
  expect((await call('penaltyPaid', { memberId: 2, amount: 153 }, boss)).status).toBe(200);
  expect((await call('state', undefined, boss)).body.members.find((x: any) => x.id === 2).dues.penalty).toBe(0);
  expect((await call('state', undefined, me)).body.group.pool).toBeGreaterThan(0);
  expect((await call('limit', { g1: 4, g2: 5 }, me)).body.limit).toBe(40000);
  expect((await call('limit', { g1: 4, g2: 4 }, me)).status).toBe(400);
  expect((await call('loans', { amount: 50000, months: 3, g1: 4, g2: 5 }, me)).status).toBe(400);
  expect((await call('loans', { amount: 50000, months: 3, g1: 4, g2: 5, reason: 'School fees' }, me)).status).toBe(200);
  loan = (await call('state', undefined, me)).body.loans[0];
  expect(loan.over_limit).toBe(true);
  expect(loan.limit_amount).toBe(40000);
  expect((await call('agree', { loanId: 2 }, g1)).status).toBe(200);
  expect((await call('agree', { loanId: 2 }, g2)).status).toBe(200);
  expect((await call('review', { loanId: 2 }, cash)).status).toBe(200);
  expect((await call('approve', { loanId: 2 }, boss)).status).toBe(200);
  expect((await call('state', undefined, me)).body.me.free).toBe(0);

  // savings are whole shares, and the manager can correct an entry
  const base = (await call('state', undefined, boss)).body.members.find((x: any) => x.id === 6).savings;
  expect((await call('savings', { memberId: 6, amount: 1500 }, cash)).status).toBe(400);
  expect((await call('savings', { memberId: 6, amount: 2000 }, cash)).status).toBe(200);
  let m6 = (await call('state', undefined, boss)).body.members.find((x: any) => x.id === 6);
  expect(m6.savings).toBe(base + 2000);
  expect(m6.held).toBe(Math.floor((base + 2000) / 1000));
  expect(m6.entries[0].amount).toBe(2000);
  const entry = m6.entries[0].id;
  expect((await call('editSaving', { savingId: entry, amount: 3000 }, cash)).status).toBe(403);
  expect((await call('editSaving', { savingId: entry, amount: 2500 }, boss)).status).toBe(400);
  expect((await call('editSaving', { savingId: entry, amount: 3000 }, boss)).status).toBe(200);
  m6 = (await call('state', undefined, boss)).body.members.find((x: any) => x.id === 6);
  expect(m6.savings).toBe(base + 3000);
  expect((await call('voidSaving', { savingId: m6.entries[0].id }, boss)).status).toBe(200);
  expect((await call('state', undefined, boss)).body.members.find((x: any) => x.id === 6).savings).toBe(base);

  // each member chooses own shares: 3 shares = 3,000 saved now and every month
  expect((await call('members', { name: 'Three', phone: '10', password, shares: 3 }, cash)).status).toBe(200);
  const three = (await call('state', undefined, boss)).body.members.find((x: any) => x.name === 'Three');
  expect(three.savings).toBe(3000);
  expect(three.dues).toMatchObject({ shares: 3, monthly: 3000, owed: 0, status: 'paid' });

  // the manager changes the monthly amount from next month; missing a month brings the penalty
  expect((await call('setShares', { memberId: three.id, shares: 5 }, cash)).status).toBe(403);
  expect((await call('setShares', { memberId: three.id, shares: 5 }, boss)).status).toBe(200);
  expect((await call('state', undefined, boss)).body.members.find((x: any) => x.id === three.id).dues.monthly).toBe(3000);
  now = '2026-07-31';
  const late = (await call('state', undefined, boss)).body.members.find((x: any) => x.id === three.id);
  expect(late.dues).toMatchObject({ shares: 5, monthly: 5000, owed: 5000, penalty: 250, status: 'late' });

  // the page is made of small files that the server hands out
  const site = url.replace('/api/', '');
  const page = await fetch(site + '/');
  expect(await page.text()).toContain('/ui/main.js');
  for (const file of ['core', 'helpers', 'dashboard', 'members', 'loans', 'settings', 'main']) {
    const r = await fetch(`${site}/ui/${file}.js`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('javascript');
  }
  expect((await fetch(site + '/ui/nothing.js')).status).toBe(404);
  server.close();
}, 60_000);
IKI_EOF
pnpm test
echo "Done. Stop the app (Ctrl+C), then start it again."
