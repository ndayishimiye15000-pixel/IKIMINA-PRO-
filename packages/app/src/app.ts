import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { can, type Action, type Role } from '../../db/src/permissions';
import { allocateRepayment } from '../../shared/src/allocation';
import { lockShares, splitCharge } from '../../shared/src/guarantee';
import { addMonths, cycleInfo, statement } from '../../shared/src/loan';
import { monthlyDues, returnShare, toShares } from '../../shared/src/shares';

type User = { id: number; role: Role; groupId: number; memberId: number; name: string };
const CYCLE_PROFIT_CHARGES = [
  { name: 'System subscription', amount: 5_000 },
  { name: 'Manager reward', amount: 5_000 },
  { name: 'Treasurer reward', amount: 5_000 },
];
const CYCLE_PROFIT_CHARGE_TOTAL = CYCLE_PROFIT_CHARGES.reduce((sum, charge) => sum + charge.amount, 0);

export async function migrate(db: any) {
  await db.exec('create table if not exists migrations (name text primary key)');
  for (const name of ['001_init.sql', '002_users.sql', '003_loan_flow.sql', '004_cycles.sql', '005_guarantees.sql', '006_limits.sql', '007_shares.sql', '008_share_buys.sql', '009_member_shares.sql', '010_share_changes.sql', '011_multi_tenant.sql', '012_audit_logs.sql', '013_saving_cycle.sql', '014_loan_guarantors_setting.sql', '015_loan_review_process.sql', '016_cycle_settlement.sql']) {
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
const groupName = (v: unknown) => {
  const s = String(v ?? '').trim();
  need(s.length >= 2 && s.length <= 60, 'Group name must be 2 to 60 characters', 400);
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
function splitWeighted(total: number, rows: { id: number; weight: number }[]): Map<number, number> {
  const result = new Map(rows.map(row => [row.id, 0]));
  const denominator = rows.reduce((sum, row) => sum + BigInt(row.weight), 0n);
  if (!rows.length || denominator <= 0n || total === 0) return result;
  const sign = total < 0 ? -1n : 1n;
  const value = BigInt(Math.abs(total));
  const parts = rows.map(row => {
    const scaled = value * BigInt(row.weight);
    return { id: row.id, amount: scaled / denominator, remainder: scaled % denominator };
  });
  let left = value - parts.reduce((sum, part) => sum + part.amount, 0n);
  parts.sort((a, b) => a.remainder === b.remainder
    ? a.id - b.id
    : a.remainder > b.remainder ? -1 : 1);
  for (let i = 0; left > 0n; i++, left--) parts[i].amount++;
  for (const part of parts) result.set(part.id, Number(part.amount * sign));
  return result;
}

export function createApp(db: any, setupCode: string, today: () => string = kigaliToday) {
  const sessions = new Map<string, { id: number; until: number }>();
  const fails = new Map<string, { n: number; until: number }>();
  const all = async (sql: string, p: unknown[] = [], on = db) => (await on.query(sql, p)).rows as any[];
  const one = async (sql: string, p: unknown[] = [], on = db) => (await all(sql, p, on))[0];

  const token = (req: IncomingMessage) => /sid=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
  const unavailableGroup = (g: any) => {
    if (g?.status === 'suspended') throw new Bad('This group is suspended. Contact Ikimina Pro support.', 403);
    if (g?.subscription_expires_at && g.subscription_expires_at < today()) {
      throw new Bad('This group subscription has expired. Contact Ikimina Pro support.', 403);
    }
  };
  async function userOf(req: IncomingMessage): Promise<User | undefined> {
    const s = sessions.get(token(req));
    if (!s || s.until < Date.now()) return;
    const u = await one(`select u.id, u.role, coalesce(u.group_id, 0) as "groupId",
      coalesce(u.member_id, 0) as "memberId", coalesce(m.name, u.phone) as name
      from users u left join members m on m.id = u.member_id and m.group_id = u.group_id
      where u.id = $1`, [s.id]);
    if (u && u.role !== 'super_admin') {
      unavailableGroup(await one('select status, subscription_expires_at::text from groups where id = $1', [u.groupId]));
    }
    return u;
  }
  const may = (u: User, a: Action, memberId?: number, memberRole?: Role) =>
    can(u, a, { groupId: u.groupId, memberId, memberRole });
  const group = (id: number, on = db) =>
    one('select name, interest_rate r, cycle_start::text s, cycle_end::text e, share_value v, start_shares n, loans_need_guarantors as "loansNeedGuarantors" from groups where id = $1', [id], on);
  const ensureSuperAdmin = async () => {
    const phone = String(process.env.SUPER_ADMIN_PHONE ?? '').trim();
    const password = process.env.SUPER_ADMIN_PASSWORD;
    if (!phone || !password) return;
    if (!await one("select 1 from users where role = 'super_admin' and phone = $1", [phone])) {
      await db.query(`insert into users (group_id, member_id, phone, password_hash, role)
        values (null, null, $1, $2, 'super_admin') on conflict (phone) do nothing`, [phone, hash(password)]);
    }
  };

  const person = async (u: User, memberId: unknown, on = db) => {
    const p = await one(`select m.id, u.role from members m join users u on u.member_id = m.id
      where m.id = $1 and m.group_id = $2 and u.group_id = m.group_id`, [whole(memberId), u.groupId], on);
    need(p, 'Member not found', 404);
    return p as { id: number; role: Role };
  };
  // Staff cannot record money or handle their own loan requests.
  const mayRecord = (u: User, p: { id: number; role: Role }) =>
    p.id !== u.memberId && (u.role === 'treasurer' || (u.role === 'manager' && p.role === 'treasurer'));
  const mayReview = (u: User, p: { id: number; role: Role }) =>
    may(u, 'reviewLoan', p.id, p.role);
  const mayApprove = (u: User, p: { id: number; role: Role }) =>
    may(u, 'approveLoan', p.id, p.role);

  const loanOf = async (u: User, id: unknown, on = db) => {
    const l = await one(`select l.id, l.member_id, m.group_id, l.amount, l.interest_rate, l.months, l.status,
      l.start_date::text as start_date, l.over_limit from loans l join members m on m.id = l.member_id
      where l.id = $1 and m.group_id = $2`, [whole(id), u.groupId], on);
    need(l, 'Loan not found', 404);
    return l;
  };

  async function stmt(l: any, on = db, asOf = today()) {
    const pays = (await all(`select r.paid_on::text as date, r.charges, r.interest, r.principal from repayments r
      join loans l on l.id = r.loan_id join members m on m.id = l.member_id
      where r.loan_id = $1 and m.group_id = $2 and r.voided_at is null order by r.paid_on, r.id`, [l.id, l.group_id], on))
      .map(p => ({ date: p.date, charges: Number(p.charges), interest: Number(p.interest), principal: Number(p.principal) }));
    const extra = await one(`select coalesce(sum(c.amount),0) c from charges c
      join loans l on l.id = c.loan_id join members m on m.id = l.member_id
      where c.loan_id = $1 and m.group_id = $2 and c.approved`, [l.id, l.group_id], on);
    return statement(
      { amount: Number(l.amount), rate: Number(l.interest_rate), months: l.months, startDate: l.start_date ?? asOf },
      Number(extra.c), pays, asOf);
  }

  const savingsOf = async (id: number, groupId: number, on = db) => {
    const r = await one(`select coalesce((select sum(amount) from savings where member_id = $1 and voided_at is null), 0)
      - coalesce((select sum(amount) from deductions where member_id = $1), 0) as v
      where exists (select 1 from members where id = $1 and group_id = $2)`, [id, groupId], on);
    return Number(r.v);
  };
  // Savings not locked by an open loan. A person loses room to guarantee as more is locked.
  const freeOf = async (id: number, groupId: number, on = db) => {
    const r = await one(`select coalesce(sum(p.amount), 0) v from pledges p join loans l on l.id = p.loan_id
      join members owner on owner.id = l.member_id join members pledged on pledged.id = p.member_id
      where p.member_id = $1 and owner.group_id = $2 and pledged.group_id = owner.group_id and l.status = 'approved'`, [id, groupId], on);
    return Math.max(0, (await savingsOf(id, groupId, on)) - Number(r.v));
  };
  const allAgreed = async (loanId: number, groupId: number, on = db) => {
    const counts = await one(`select count(*) total, count(*) filter (where g.status = 'agreed') agreed from guarantees g join loans l on l.id = g.loan_id
      join members m on m.id = l.member_id join members guarantor on guarantor.id = g.member_id
      where g.loan_id = $1 and m.group_id = $2 and guarantor.group_id = m.group_id`, [loanId, groupId], on);
    return Number(counts.total) === 0 || (Number(counts.total) === 2 && Number(counts.agreed) === 2);
  };
  const reviewable = async (loanId: number, groupId: number, on = db) => {
    const counts = await one(`select count(*) total,
      count(*) filter (where g.status = 'agreed') agreed,
      count(*) filter (where g.status = 'declined') declined
      from guarantees g join loans l on l.id = g.loan_id
      join members m on m.id = l.member_id join members guarantor on guarantor.id = g.member_id
      where g.loan_id = $1 and m.group_id = $2 and guarantor.group_id = m.group_id`, [loanId, groupId], on);
    return Number(counts.total) === 0
      || (Number(counts.total) === 2 && (Number(counts.agreed) === 2 || Number(counts.declined) > 0));
  };
  const availableCash = async (groupId: number, on = db) => {
    const r = await one(`select
      coalesce((select sum(s.amount) from savings s join members m on m.id = s.member_id
        where m.group_id = $1 and s.voided_at is null), 0)
      + coalesce((select sum(r.amount) from repayments r join loans l on l.id = r.loan_id
        join members m on m.id = l.member_id
        where m.group_id = $1 and r.source = 'cash' and r.voided_at is null), 0)
      + coalesce((select sum(p.amount) from penalty_payments p join members m on m.id = p.member_id
        where m.group_id = $1 and p.source = 'cash'), 0)
      - coalesce((select sum(l.amount) from loans l join members m on m.id = l.member_id
        where m.group_id = $1 and l.status in ('approved', 'paid')), 0)
      - coalesce((select sum(e.amount) from expenses e where e.group_id = $1), 0)
      - coalesce((select sum(s.system_subscription_charge) from cycle_settlements s where s.group_id = $1), 0)
      - coalesce((select sum(p.amount) from cycle_settlement_payouts p
        join cycle_settlements s on s.id = p.settlement_id where s.group_id = $1), 0) amount`, [groupId], on);
    return Number(r.amount);
  };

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
  const keepsLocked = async (memberId: number, groupId: number, newTotal: number, on: any) => {
    const r = await one(`select coalesce(sum(p.amount), 0) v from pledges p join loans l on l.id = p.loan_id
      join members owner on owner.id = l.member_id join members pledged on pledged.id = p.member_id
      where p.member_id = $1 and owner.group_id = $2 and pledged.group_id = owner.group_id and l.status = 'approved'`, [memberId, groupId], on);
    need(newTotal >= Number(r.v), `This would take savings below RWF ${Number(r.v).toLocaleString('en')}, which is locked for a loan`, 400);
  };

  // Shares a member saves in a month: the last change set from that month on, else the shares chosen
  // at registration plus any added before. Changes always start from the next month.
  const planOf = async (memberId: number, groupId: number, on = db) => {
    const mem = await one('select shares from members where id = $1 and group_id = $2', [memberId, groupId], on);
    const buys = (await all(`select b.shares, to_char(b.bought_on, 'YYYY-MM-DD') d from share_buys b
      join members m on m.id = b.member_id where b.member_id = $1 and m.group_id = $2`, [memberId, groupId], on))
      .map(r => ({ from: addMonths(r.d as string, 1).slice(0, 7), n: Number(r.shares) }));
    const changes = (await all(`select c.shares, c.from_month f from share_changes c
      join members m on m.id = c.member_id where c.member_id = $1 and m.group_id = $2 order by c.from_month, c.id`, [memberId, groupId], on))
      .map(r => ({ from: r.f as string, n: Number(r.shares) }));
    return (month: string) => {
      const c = changes.filter(x => x.from <= month).pop();
      return c ? c.n : Number(mem?.shares ?? 0) + buys.filter(x => x.from <= month).reduce((a, x) => a + x.n, 0);
    };
  };

  // Full shares due each month, and what is owed or fined so far in this cycle.
  const duesOf = async (g: any, memberId: number, groupId: number, on = db) => {
    const info = cycleInfo(g.s, today(), g.e);
    const sv = Number(g.v);
    const mem = await one('select joined_on::text j, shares from members where id = $1 and group_id = $2', [memberId, groupId], on);
    const own = Number(mem?.shares ?? 0);
    if (!info.started || sv * own <= 0) return null;
    const sharesIn = await planOf(memberId, groupId, on);
    const from = (mem?.j && mem.j > info.thisStart ? mem.j : info.thisStart).slice(0, 7);
    const list = async (table: string) => (await all(`select to_char(x.paid_on, 'YYYY-MM-DD') date, x.amount from ${table} x
      join members m on m.id = x.member_id where x.member_id = $1 and m.group_id = $2 and x.paid_on >= $3
      ${table === 'savings' ? 'and x.voided_at is null' : ''} order by x.paid_on, x.id`,
      [memberId, groupId, from + '-01'], on)).map(r => ({ date: r.date as string, amount: Number(r.amount) }));
    const now = sharesIn(today().slice(0, 7));
    return { shares: now, monthly: sv * now, ...monthlyDues({
      monthly: month => sv * sharesIn(month), from, today: today(), saved: await list('savings'), fines: await list('penalty_payments'),
    }) };
  };

  const settlementHistory = async (groupId: number, on = db) => {
    const settlements = await all(`select * from cycle_settlements where group_id = $1
      order by cycle_end desc, id desc`, [groupId], on);
      return Promise.all(settlements.map(async settlement => {
        const payouts = (await all(`select p.member_id, m.name, p.paid_shares, p.savings, p.profit,
          p.profit_charge, p.role_reward, p.deductions, p.loan_deduction, p.penalty_deduction, p.amount,
          p.remaining_debt, p.cash_reduction
          from cycle_settlement_payouts p join members m on m.id = p.member_id
          where p.settlement_id = $1 order by m.name, m.id`, [settlement.id], on)).map(row => ({
          id: Number(row.member_id),
          memberId: Number(row.member_id),
          member: row.name,
          shares: Number(row.paid_shares),
          savings: Number(row.savings),
          grossProfit: Number(row.profit),
          profit: Number(row.profit),
          charge: Number(row.profit_charge),
          netProfit: Number(row.profit) - Number(row.profit_charge),
          roleReward: Number(row.role_reward),
          deductions: Number(row.deductions),
          loanDeduction: Number(row.loan_deduction),
          penaltyDeduction: Number(row.penalty_deduction),
          amount: Number(row.amount),
          remainingDebt: Number(row.remaining_debt),
          cashReduction: Number(row.cash_reduction),
        }));
        const totalShares = payouts.reduce((sum, payout) => sum + payout.shares, 0);
        return {
          id: Number(settlement.id),
          start: settlement.cycle_start,
          end: settlement.cycle_end,
          closedAt: settlement.closed_at,
          cashAvailable: Number(settlement.cash_available),
          totalSavings: Number(settlement.total_savings),
          totalProfit: Number(settlement.total_profit),
          totalProfitCharges: Number(settlement.total_profit_charges),
          profitCharges: [
            { name: 'System subscription', amount: Number(settlement.system_subscription_charge) },
            { name: 'Manager reward', amount: Number(settlement.manager_reward_charge) },
            { name: 'Treasurer reward', amount: Number(settlement.treasurer_reward_charge) },
          ],
          netProfit: Number(settlement.total_profit) - Number(settlement.total_profit_charges),
          totalDeductions: Number(settlement.total_deductions),
          totalPayout: Number(settlement.total_payout),
          cashDifference: Number(settlement.cash_difference),
          roundingDifference: Number(settlement.rounding_difference),
          cashShortfall: Number(settlement.cash_shortfall),
          unallocatedProfit: Number(settlement.unallocated_profit),
          payouts: payouts.map(payout => ({
            ...payout,
            sharePercent: totalShares > 0 ? payout.shares / totalShares * 100 : 0,
          })),
        };
      }));
  };

  async function cycleSettlement(groupId: number, on = db) {
    const g = await group(groupId, on);
    need(today() > g.e, 'The cycle can only be closed after its end date.', 400);
    const existing = await one(`select id from cycle_settlements
      where group_id = $1 and cycle_start = $2 and cycle_end = $3`, [groupId, g.s, g.e], on);
    if (existing) {
      const [settlement] = (await settlementHistory(groupId, on))
        .filter(item => item.id === Number(existing.id));
      return { ...settlement, closed: true };
    }

    const members = await all('select id, name, joined_on::text as joined_on from members where group_id = $1 order by id', [groupId], on);
    const rewardRecipients = await all(`select member_id, role from users
      where group_id = $1 and role in ('manager', 'treasurer') and member_id is not null`,
    [
