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
    // Dashboard totals and trends are assembled from posted records only.
    const monthKeys: string[] = [];
    const monthNames: string[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(today() + 'T12:00:00Z');
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() - i);
      const key = d.toISOString().slice(0, 7);
      monthKeys.push(key);
      monthNames.push(d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }));
    }
    const dashboardArgs = u.role === 'member' ? [u.groupId, u.memberId] : [u.groupId];
    const savingsRows = await all(`select s.amount, s.paid_on::text date from savings s
      join members m on m.id = s.member_id where m.group_id = $1
      and s.voided_at is null ${u.role === 'member' ? 'and s.member_id = $2' : ''} order by s.paid_on`, dashboardArgs);
    const repaymentRows = await all(`select r.amount, r.paid_on::text date from repayments r
      join loans l on l.id = r.loan_id join members m on m.id = l.member_id
      where m.group_id = $1 and r.voided_at is null ${u.role === 'member' ? 'and l.member_id = $2' : ''} order by r.paid_on`, dashboardArgs);
    const loanRows = await all(`select l.amount, l.start_date::text date from loans l
      join members m on m.id = l.member_id where m.group_id = $1
      and l.status in ('approved','paid') ${u.role === 'member' ? 'and l.member_id = $2' : ''}
      and l.start_date is not null order by l.start_date`, dashboardArgs);
    const chargeRows = await all(`select c.amount, l.start_date::text date from charges c
      join loans l on l.id = c.loan_id join members m on m.id = l.member_id
      where m.group_id = $1 and c.approved ${u.role === 'member' ? 'and l.member_id = $2' : ''}`, dashboardArgs);
    const savingsTrend = monthKeys.map(key => savingsRows
      .filter(r => r.date.slice(0, 7) <= key)
      .reduce((sum, r) => sum + Number(r.amount), 0));
    const loansIssued = monthKeys.map(key => loanRows
      .filter(r => r.date.slice(0, 7) === key)
      .reduce((sum, r) => sum + Number(r.amount), 0));
    const loansRepaid = monthKeys.map(key => repaymentRows
      .filter(r => r.date.slice(0, 7) === key)
      .reduce((sum, r) => sum + Number(r.amount), 0));
    const income = monthKeys.map(key => repaymentRows
      .filter(r => r.date.slice(0, 7) === key)
      .reduce((sum, r) => sum + Number(r.amount), 0));
    const expenses = monthKeys.map(key => chargeRows
      .filter(r => r.date && r.date.slice(0, 7) === key)
      .reduce((sum, r) => sum + Number(r.amount), 0));
    const totalIssued = loanRows.reduce((sum, r) => sum + Number(r.amount), 0);
    const totalRepaid = repaymentRows.reduce((sum, r) => sum + Number(r.amount), 0);
    const totalContributions = savingsRows.reduce((sum, r) => sum + Number(r.amount), 0);
    const totalExpenses = chargeRows.reduce((sum, r) => sum + Number(r.amount), 0);
    const openLoans = loans.filter(l => l.status === 'approved');
    const outstanding = openLoans.reduce((sum, l) => sum + Number(l.principalLeft || 0), 0);
    const transactionScope = u.role === 'member'
      ? ' and s.member_id = $2'
      : '';
    const savingTransactions = await all(`select s.paid_on::text date, 'save' activity, m.name, s.amount
      from savings s join members m on m.id = s.member_id
      where m.group_id = $1 and s.voided_at is null${transactionScope}
      order by s.paid_on desc, s.id desc limit 10`, dashboardArgs);
    const repayScope = u.role === 'member' ? ' and l.member_id = $2' : '';
    const repaymentTransactions = await all(`select r.paid_on::text date, 'repay' activity, m.name, r.amount
      from repayments r join loans l on l.id = r.loan_id join members m on m.id = l.member_id
      where m.group_id = $1 and r.voided_at is null${repayScope}
      order by r.paid_on desc, r.id desc limit 10`, dashboardArgs);
    const loanScope = u.role === 'member' ? ' and l.member_id = $2' : '';
    const loanTransactions = await all(`select l.start_date::text date, 'loan' activity, m.name, l.amount
      from loans l join members m on m.id = l.member_id
      where m.group_id = $1 and l.status in ('approved','paid') and l.start_date is not null${loanScope}
      order by l.start_date desc, l.id desc limit 10`, dashboardArgs);
    const recentTransactions = [...savingTransactions, ...repaymentTransactions, ...loanTransactions]
      .map(r => ({ date: r.date, activity: r.activity, name: r.name, amount: Number(r.amount) }))
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 8);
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
      dashboard: {
        months: monthNames,
        cards: [
          total,
          toShares(total, sv).shares,
          u.role === 'member' ? await freeOf(u.memberId) : total,
          outstanding,
          totalContributions,
          totalIssued,
          totalRepaid,
          totalExpenses,
        ],
        savings: savingsTrend,
        loans: monthKeys.map((key, i) => [loansIssued[i], loansRepaid[i]]),
        money: monthKeys.map((key, i) => [income[i], expenses[i]]),
        transactions: recentTransactions,
      },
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
