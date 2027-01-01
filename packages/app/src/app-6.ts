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
  for (const name of ['001_init.sql', '002_users.sql', '003_loan_flow.sql', '004_cycles.sql', '005_guarantees.sql', '006_limits.sql', '007_shares.sql', '008_share_buys.sql', '009_member_shares.sql', '010_share_changes.sql', '011_multi_tenant.sql', '012_audit_logs.sql', '013_saving_cycle.sql', '014_loan_guarantors_setting.sql', '015_loan_review_process.sql', '016_cycle_settlement.sql', '017_void_expenses.sql']) {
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
      - coalesce((select sum(e.amount) from expenses e where e.group_id = $1 and e.voided_at is null), 0)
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
    const saved = await group(groupId, on);
    need(today() > saved.s, 'The cycle can only be closed after its start date.', 400);
    // The manager may close early: the cycle then ends today.
    const g = { ...saved, e: today() < saved.e ? today() : saved.e };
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
    [groupId], on);
    const savings = await all(`select s.member_id, coalesce(sum(s.amount), 0) amount from savings s
      join members m on m.id = s.member_id
      where m.group_id = $1 and s.voided_at is null and s.paid_on between $2 and $3
      group by s.member_id`, [groupId, g.s, g.e], on);
    const paidShares = await all(`select s.member_id, coalesce(sum(s.paid_shares), 0) shares from savings s
      join members m on m.id = s.member_id
      where m.group_id = $1 and s.voided_at is null and s.paid_on between $2 and $3
      group by s.member_id`, [groupId, g.s, g.e], on);
    const taken = await all(`select d.member_id, coalesce(sum(d.amount), 0) amount from deductions d
      join members m on m.id = d.member_id
      where m.group_id = $1 and d.taken_on between $2 and $3
      group by d.member_id`, [groupId, g.s, g.e], on);
    const collected = await one(`select
      coalesce((select sum(r.interest) from repayments r join loans l on l.id = r.loan_id
        join members m on m.id = l.member_id
        where m.group_id = $1 and r.voided_at is null and r.paid_on between $2 and $3), 0)
      + coalesce((select sum(p.amount) from penalty_payments p join members m on m.id = p.member_id
        where m.group_id = $1 and p.paid_on between $2 and $3), 0) income,
      coalesce((select sum(e.amount) from expenses e
        where e.group_id = $1 and e.voided_at is null and e.spent_on between $2 and $3), 0) expenses`,
    [groupId, g.s, g.e], on);
    const profit = Number(collected.income) - Number(collected.expenses);

    const savingsByMember = new Map(savings.map(row => [Number(row.member_id), Number(row.amount)]));
    const sharesByMember = new Map(paidShares.map(row => [Number(row.member_id), Number(row.shares)]));
    const takenByMember = new Map(taken.map(row => [Number(row.member_id), Number(row.amount)]));
    const paidShareWeights = members.map(member => ({
      id: Number(member.id),
      weight: Math.round((sharesByMember.get(Number(member.id)) ?? 0) * 1_000_000),
    }));
    const totalPaidShareWeight = paidShareWeights.reduce((sum, row) => sum + row.weight, 0);
    const chargeWarning = profit < CYCLE_PROFIT_CHARGE_TOTAL
      ? 'Profit after expenses must be at least 15,000 RWF to cover the cycle charges. The cycle cannot close, and no charges will be taken from savings.'
      : totalPaidShareWeight <= 0
        ? 'No shares were paid during this cycle, so the charges cannot be allocated. The cycle cannot close.'
        : !rewardRecipients.some(row => row.role === 'treasurer')
          ? 'Assign a treasurer before closing the cycle so the treasurer reward can be paid.'
        : null;
    const canClose = chargeWarning === null;
    const profitChargeByMember = canClose
      ? splitWeighted(CYCLE_PROFIT_CHARGE_TOTAL, paidShareWeights)
      : new Map(members.map(member => [Number(member.id), 0]));
    const netProfitByMember = splitWeighted(
      profit - (canClose ? CYCLE_PROFIT_CHARGE_TOTAL : 0),
      paidShareWeights,
    );
    const roleRewardByMember = new Map(members.map(member => [Number(member.id), 0]));
    if (canClose) {
      for (const role of ['manager', 'treasurer'] as const) {
        const recipients = rewardRecipients.filter(row => row.role === role);
        const rewardName = role === 'manager' ? 'Manager reward' : 'Treasurer reward';
        const rewardAmount = CYCLE_PROFIT_CHARGES.find(charge => charge.name === rewardName)?.amount ?? 0;
        const allocations = splitWeighted(rewardAmount, recipients.map(row => ({
          id: Number(row.member_id),
          weight: 1,
        })));
        for (const [memberId, amount] of allocations) roleRewardByMember.set(memberId, amount);
      }
    }
    const profitByMember = new Map(members.map(member => {
      const memberId = Number(member.id);
      return [memberId, (netProfitByMember.get(memberId) ?? 0) + (profitChargeByMember.get(memberId) ?? 0)];
    }));

    const loans = await all(`select l.id, l.member_id, m.group_id, l.amount, l.interest_rate, l.months, l.status,
      l.start_date::text as start_date from loans l join members m on m.id = l.member_id
      where m.group_id = $1 and l.status in ('approved', 'paid')`, [groupId], on);
    const loanDebt = new Map<number, number>();
    for (const loan of loans) {
      const balance = (await stmt(loan, on)).total;
      loanDebt.set(Number(loan.member_id), (loanDebt.get(Number(loan.member_id)) ?? 0) + Number(balance));
    }

    const afterEnd = new Date(`${g.e}T00:00:00Z`);
    afterEnd.setUTCDate(afterEnd.getUTCDate() + 1);
    const duesDate = today() < afterEnd.toISOString().slice(0, 10)
      ? today()
      : afterEnd.toISOString().slice(0, 10);
    const penaltyDebt = new Map<number, number>();
    for (const member of members) {
      const memberId = Number(member.id);
      if (Number(g.v) <= 0) {
        penaltyDebt.set(memberId, 0);
        continue;
      }
      const from = member.joined_on && member.joined_on > g.s ? member.joined_on : g.s;
      const sharesIn = await planOf(memberId, groupId, on);
      const paid = await all(`select to_char(s.paid_on, 'YYYY-MM-DD') date, s.amount from savings s
        where s.member_id = $1 and s.voided_at is null and s.paid_on between $2 and $3
        order by s.paid_on, s.id`, [memberId, from, g.e], on);
      const fines = await all(`select to_char(p.paid_on, 'YYYY-MM-DD') date, p.amount from penalty_payments p
        where p.member_id = $1 and p.paid_on between $2 and $3 order by p.paid_on, p.id`,
      [memberId, from, g.e], on);
      const dues = monthlyDues({
        monthly: month => Number(g.v) * sharesIn(month),
        from: from.slice(0, 7),
        today: duesDate,
        saved: paid.map(row => ({ date: row.date, amount: Number(row.amount) })),
        fines: fines.map(row => ({ date: row.date, amount: Number(row.amount) })),
      });
      penaltyDebt.set(memberId, dues.penalty);
    }

    const rows = members.map(member => {
      const memberId = Number(member.id);
      const saved = savingsByMember.get(memberId) ?? 0;
      const takenSavings = takenByMember.get(memberId) ?? 0;
      const profitShare = profitByMember.get(memberId) ?? 0;
      const profitCharge = profitChargeByMember.get(memberId) ?? 0;
      const netProfit = profitShare - profitCharge;
      const roleReward = roleRewardByMember.get(memberId) ?? 0;
      const beforeDebt = Math.max(0, saved + netProfit + roleReward - takenSavings);
      const loanDeduction = Math.min(loanDebt.get(memberId) ?? 0, beforeDebt);
      const penaltyDeduction = Math.min(penaltyDebt.get(memberId) ?? 0, beforeDebt - loanDeduction);
      const deductions = takenSavings + loanDeduction + penaltyDeduction;
      return {
        id: memberId,
        member: member.name,
        shares: sharesByMember.get(memberId) ?? 0,
        sharePercent: totalPaidShareWeight > 0
          ? Math.round((sharesByMember.get(memberId) ?? 0) * 1_000_000) / totalPaidShareWeight * 100
          : 0,
        savings: saved,
        profit: profitShare,
        grossProfit: profitShare,
        charge: profitCharge,
        netProfit,
        roleReward,
        deductions,
        loanDeduction,
        penaltyDeduction,
        amount: Math.max(0, beforeDebt - loanDeduction - penaltyDeduction),
        remainingDebt: (loanDebt.get(memberId) ?? 0) - loanDeduction
          + (penaltyDebt.get(memberId) ?? 0) - penaltyDeduction,
        cashReduction: 0,
      };
    });

    const expectedPayout = rows.reduce((sum, row) => sum + row.amount, 0);
    const rawCash = await availableCash(groupId, on);
    const cashAvailable = Math.max(0, rawCash - (canClose ? CYCLE_PROFIT_CHARGES[0].amount : 0));
    if (expectedPayout > cashAvailable) {
      const paidByMember = splitWeighted(cashAvailable, rows.map(row => ({ id: row.id, weight: row.amount })));
      for (const row of rows) {
        const amount = paidByMember.get(row.id) ?? 0;
        row.cashReduction = row.amount - amount;
        row.amount = amount;
      }
    }
    const totalPayout = rows.reduce((sum, row) => sum + row.amount, 0);
    const allocatedProfit = rows.reduce((sum, row) => sum + row.profit, 0);
    const unallocatedProfit = profit - allocatedProfit;
    return {
      closed: false,
      canClose,
      chargeWarning,
      start: g.s,
      end: g.e,
      totalSavings: members.reduce((sum, member) => sum + (savingsByMember.get(Number(member.id)) ?? 0), 0),
      totalProfit: profit,
      totalProfitCharges: canClose ? CYCLE_PROFIT_CHARGE_TOTAL : 0,
      requiredProfitCharges: CYCLE_PROFIT_CHARGE_TOTAL,
      profitCharges: CYCLE_PROFIT_CHARGES,
      netProfit: profit - (canClose ? CYCLE_PROFIT_CHARGE_TOTAL : 0),
      totalDeductions: rows.reduce((sum, row) => sum + row.deductions, 0),
      cashAvailable,
      totalPayout,
      cashDifference: cashAvailable - totalPayout,
      roundingDifference: profit - allocatedProfit - unallocatedProfit,
      cashShortfall: expectedPayout - totalPayout,
      unallocatedProfit,
      payouts: rows,
    };
  }

  // What the borrower and 2 guarantors can cover together (their free savings).
  const poolOf = async (u: User, g1: number, g2: number, on = db) => {
    need(g1 !== g2 && g1 !== u.memberId && g2 !== u.memberId, 'Pick 2 different guarantors, not yourself', 400);
    for (const id of [g1, g2]) {
      need(await one('select 1 from members where id = $1 and group_id = $2', [id, u.groupId], on), 'Member not found', 404);
    }
    return (await freeOf(u.memberId, u.groupId, on)) + (await freeOf(g1, u.groupId, on)) + (await freeOf(g2, u.groupId, on));
  };

  // Take money from savings for a loan, as a payment.
  async function seize(tx: any, l: any, memberId: number, amount: number) {
    const s = await stmt(l, tx);
    const amt = Math.min(amount, s.total);
    if (amt <= 0) return;
    const a = allocateRepayment(amt, { charges: s.charges, interest: s.interest + s.capitalized, principal: s.principal });
    await tx.query(`insert into deductions (loan_id, member_id, amount, taken_on)
      select l.id, m.id, $3, $4 from loans l join members owner on owner.id = l.member_id
      join members m on m.id = $2 and m.group_id = owner.group_id
      where l.id = $1 and owner.group_id = $5`, [l.id, memberId, amt, today(), l.group_id]);
    await tx.query(`insert into repayments (loan_id, amount, charges, interest, principal, excess, paid_on, source)
      select l.id,$2,$3,$4,$5,$6,$7,'savings' from loans l join members m on m.id = l.member_id
      where l.id = $1 and m.group_id = $8`, [l.id, amt, a.charges, a.interest, a.principal, a.excess, today(), l.group_id]);
    await tx.query(`update pledges set amount = amount - $1 where loan_id = $2 and member_id = $3
      and exists (select 1 from loans l join members m on m.id = l.member_id
        join members pledged on pledged.id = pledges.member_id
        where l.id = pledges.loan_id and m.group_id = $4 and pledged.group_id = m.group_id)`,
    [amt, l.id, memberId, l.group_id]);
    if (amt === s.total) await tx.query(`update loans set status = 'paid' where id = $1 and exists (
      select 1 from members m where m.id = loans.member_id and m.group_id = $2)`, [l.id, l.group_id]);
  }

  async function settleLoanFromPayout(tx: any, l: any, memberId: number, amount: number) {
    const s = await stmt(l, tx);
    const amt = Math.min(amount, s.total);
    if (amt <= 0) return;
    const a = allocateRepayment(amt, {
      charges: s.charges, interest: s.interest + s.capitalized, principal: s.principal,
    });
    const repayment = await one(`insert into repayments (loan_id, amount, charges, interest, principal, excess, paid_on, source)
      select l.id, $2,$3,$4,$5,$6,$7,'settlement' from loans l join members m on m.id = l.member_id
      where l.id = $1 and m.group_id = $8 returning id`,
    [l.id, amt, a.charges, a.interest, a.principal, a.excess, today(), l.group_id], tx);
    await tx.query(`update pledges set amount = amount - $1 where loan_id = $2 and member_id = $3
      and exists (select 1 from loans l join members owner on owner.id = l.member_id
        join members pledged on pledged.id = pledges.member_id
        where l.id = pledges.loan_id and owner.group_id = $4 and pledged.group_id = owner.group_id)`,
    [amt, l.id, memberId, l.group_id]);
    if (amt === s.total) await tx.query(`update loans set status = 'paid' where id = $1 and exists (
      select 1 from members m where m.id = loans.member_id and m.group_id = $2)`, [l.id, l.group_id]);
    return { repaymentId: repayment.id, loanId: l.id, memberId, amount: amt, paidOff: amt === s.total };
  }

  // Loan past its end date and not paid: take the borrower's locked savings first, then the guarantors'.
  async function settleOverdue() {
    for (const { id } of await all(`select l.id from loans l join members m on m.id = l.member_id
      where l.status = 'approved' and m.group_id is not null`)) {
      await db.transaction(async (tx: any) => {
        const l = await one(`select l.id, l.member_id, m.group_id, l.amount, l.interest_rate, l.months, l.status,
          l.start_date::text as start_date from loans l join members m on m.id = l.member_id
          where l.id = $1 and m.group_id is not null`, [id], tx);
        if (!l || l.status !== 'approved') return;
        const s = await stmt(l, tx);
        if (!s.overdue) return;
        const pl = await all(`select p.member_id, p.role, p.amount from pledges p
          join loans l on l.id = p.loan_id join members owner on owner.id = l.member_id
          join members pledged on pledged.id = p.member_id
          where p.loan_id = $1 and owner.group_id = $2 and pledged.group_id = owner.group_id
          order by p.member_id`, [id, l.group_id], tx);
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
    const info = cycleInfo(g.s, today(), g.e);
    const scope = u.role === 'member' ? 'm.id = $2' : '$2::int > 0';
    const args = [u.groupId, u.memberId];
    const members = await all(`select m.id, m.name, m.phone, u.role,
      coalesce((select sum(amount) from savings s where s.member_id = m.id and s.voided_at is null), 0)
      - coalesce((select sum(amount) from deductions d where d.member_id = m.id), 0) savings
      from members m join users u on u.member_id = m.id and u.group_id = m.group_id
      where m.group_id = $1 and ${scope} order by m.name`, args);
    const loans = await all(`select l.id, l.member_id, m.group_id, l.amount, l.interest_rate, l.months, l.status,
      l.start_date::text as start_date, l.over_limit, l.limit_amount, l.limit_reason, m.name, u.role
      from loans l join members m on m.id = l.member_id
      join users u on u.member_id = m.id and u.group_id = m.group_id
      where m.group_id = $1 and ${scope} order by l.id desc`, args);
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
      l.charges = (await all(`select c.id, c.amount, c.reason, c.approved from charges c
        join loans x on x.id = c.loan_id join members owner on owner.id = x.member_id
        where c.loan_id = $1 and owner.group_id = $2 order by c.id`, [l.id, u.groupId]))
        .map(c => ({ ...c, amount: Number(c.amount) }));
      l.guarantors = await all(`select g.member_id, m.name, g.status from guarantees g
        join loans x on x.id = g.loan_id join members owner on owner.id = x.member_id
        join members m on m.id = g.member_id and m.group_id = owner.group_id
        where g.loan_id = $1 and owner.group_id = $2 order by g.member_id`, [l.id, u.groupId]);
      l.locked = (await all(`select m.name, p.amount from pledges p join members m on m.id = p.member_id
        join loans x on x.id = p.loan_id join members owner on owner.id = x.member_id
        where p.loan_id = $1 and owner.group_id = $2 and m.group_id = owner.group_id
          and p.amount > 0 order by p.member_id`, [l.id, u.groupId])).map(x => ({ ...x, amount: Number(x.amount) }));
      l.taken = (await all(`select m.name, d.amount, d.taken_on::text as date from deductions d
        join loans x on x.id = d.loan_id join members owner on owner.id = x.member_id
        join members m on m.id = d.member_id and m.group_id = owner.group_id
        where d.loan_id = $1 and owner.group_id = $2 order by d.id`, [l.id, u.groupId])).map(x => ({ ...x, amount: Number(x.amount) }));
      const agreed = l.guarantors.filter((x: any) => x.status === 'agreed').length === 2;
      const declined = l.guarantors.some((x: any) => x.status === 'declined');
      l.actions = [];
      if (l.status === 'pending' && (l.guarantors.length === 0 || agreed || declined) && mayReview(u, p)) l.actions.push('review');
      if (l.status === 'reviewed' && mayApprove(u, p)) {
        if (!declined && await allAgreed(l.id, u.groupId)) l.actions.push('approve');
        l.actions.push('reject');
      }
      if (l.status === 'approved' && mayRecord(u, p)) l.actions.push('repay', 'charge');
      if (may(u, 'approveCharge', p.id)) l.actions.push('approveCharge');
    }
    const cashAvailable = (u.role === 'manager' || u.role === 'treasurer') ? await availableCash(u.groupId) : null;
    if (cashAvailable != null) {
      for (const l of loans) {
        if (l.status !== 'pending' && l.status !== 'reviewed') continue;
        const p = { id: l.member_id, role: l.role as Role };
        if (!mayReview(u, p) && !mayApprove(u, p)) continue;
        const borrowerLoans = loans.filter(x => x.member_id === l.member_id);
        const savings = await savingsOf(l.member_id, u.groupId);
        l.reviewContext = {
          savings,
          unpaidLoans: borrowerLoans.reduce((sum, x) => sum + (x.status === 'approved' ? Number(x.left || 0) : 0), 0),
          aboveSavings: Math.max(0, Number(l.amount) - savings),
          availableCash: cashAvailable,
        };
      }
    }
    // Shares: full shares each month, penalty when late, and the return shared by savings.
    const sv = Number(g.v);
    for (const m of members) m.dues = await duesOf(g, m.id, u.groupId);
    // The manager sees the latest saving entries so a wrong one can be corrected.
    if (u.role === 'manager') {
      for (const m of members) {
        m.entries = (await all(`select s.id, s.amount, s.paid_on::text as date from savings s
          join members owner on owner.id = s.member_id
          where s.member_id = $1 and owner.group_id = $2 and s.voided_at is null order by s.id desc limit 5`, [m.id, u.groupId]))
          .map(e => ({ id: e.id, amount: Number(e.amount), date: e.date }));
      }
    }
    const tot = await one(`select coalesce((select sum(s.amount) from savings s join members m on m.id = s.member_id
        where m.group_id = $1 and s.voided_at is null), 0)
      - coalesce((select sum(d.amount) from deductions d join members m on m.id = d.member_id where m.group_id = $1), 0) v`, [u.groupId]);
    // Profit members can expect: same period and sources as the cycle close, after expenses and charges.
    const earned = await one(`select
      (select coalesce(sum(r.interest), 0) from repayments r join loans l on l.id = r.loan_id
        join members m on m.id = l.member_id
        where m.group_id = $1 and r.voided_at is null and r.paid_on between $2 and $3) interest,
      (select coalesce(sum(p.amount), 0) from penalty_payments p join members m on m.id = p.member_id
        where m.group_id = $1 and p.paid_on between $2 and $3) penalties,
      (select coalesce(sum(amount), 0) from expenses
        where group_id = $1 and voided_at is null and spent_on between $2 and $3) expenses`, [u.groupId, g.s, g.e]);
    const pool = Math.max(0, Number(earned.interest) + Number(earned.penalties)
      - Number(earned.expenses) - CYCLE_PROFIT_CHARGE_TOTAL);
    const total = Number(tot.v);
    const people = await all('select id, name from members where group_id = $1 and id <> $2 order by name', args);
    const asks = (await all(`select l.id as loan_id, m.name, l.amount, l.months from guarantees g
      join loans l on l.id = g.loan_id join members m on m.id = l.member_id
      join members guarantor on guarantor.id = g.member_id
      where g.member_id = $1 and guarantor.group_id = $2 and m.group_id = guarantor.group_id
        and g.status = 'asked' and l.status = 'pending'`, [u.memberId, u.groupId]))
      .map(a => ({ ...a, amount: Number(a.amount) }));
    const memberScope = u.role === 'member' ? 'and m.id = $2' : '';
    const dashboardArgs = u.role === 'member' ? [u.groupId, u.memberId] : [u.groupId];
    const summary = await one(`select
      coalesce(sum((select coalesce(sum(s.amount), 0) from savings s
        where s.member_id = m.id and s.voided_at is null)), 0) contributions,
      coalesce(sum((select coalesce(sum(s.amount), 0) from savings s
        where s.member_id = m.id and s.voided_at is null)
        - (select coalesce(sum(d.amount), 0) from deductions d where d.member_id = m.id)), 0) total_savings,
      coalesce(sum((select coalesce(sum(l.amount), 0) from loans l
        where l.member_id = m.id and l.status in ('approved', 'paid'))), 0) loans_issued,
      coalesce(sum((select coalesce(sum(r.amount), 0) from repayments r join loans l on l.id = r.loan_id
        where l.member_id = m.id and r.voided_at is null)), 0) repayments,
      coalesce(sum((select coalesce(sum(r.interest), 0) from repayments r join loans l on l.id = r.loan_id
        where l.member_id = m.id and r.voided_at is null)
        + (select coalesce(sum(p.amount), 0) from penalty_payments p where p.member_id = m.id and p.source = 'cash')), 0) income
      from members m where m.group_id = $1 ${memberScope}`, dashboardArgs);
    const [year, month] = today().slice(0, 7).split('-').map(Number);
    const monthKeys = Array.from({ length: info.months }, (_, i) =>
      new Date(Date.UTC(year, month - info.months + i, 1)).toISOString().slice(0, 7));
    const fromDate = `${monthKeys[0]}-01`;
    const scoped = u.role === 'member' ? 'and m.id = $3' : '';
    const chartArgs = u.role === 'member' ? [u.groupId, fromDate, u.memberId] : [u.groupId, fromDate];
    const monthlyActivity = await all(`select month_key, kind, sum(amount) amount from (
      select to_char(s.paid_on, 'YYYY-MM') month_key, 'savings' kind, s.amount
        from savings s join members m on m.id = s.member_id
        where m.group_id = $1 and s.voided_at is null and s.paid_on >= $2 ${scoped}
      union all
      select to_char(d.taken_on, 'YYYY-MM'), 'deduction', d.amount
        from deductions d join members m on m.id = d.member_id
        where m.group_id = $1 and d.taken_on >= $2 ${scoped}
      union all
      select to_char(l.start_date, 'YYYY-MM'), 'loan', l.amount
        from loans l join members m on m.id = l.member_id
        where m.group_id = $1 and l.status in ('approved', 'paid') and l.start_date >= $2 ${scoped}
      union all
      select to_char(r.paid_on, 'YYYY-MM'), 'repayment', r.amount
        from repayments r join loans l on l.id = r.loan_id join members m on m.id = l.member_id
        where m.group_id = $1 and r.voided_at is null and r.paid_on >= $2 ${scoped}
      union all
      select to_char(r.paid_on, 'YYYY-MM'), 'interest', r.interest
        from repayments r join loans l on l.id = r.loan_id join members m on m.id = l.member_id
        where m.group_id = $1 and r.voided_at is null and r.paid_on >= $2 ${scoped}
      union all
      select to_char(p.paid_on, 'YYYY-MM'), 'penalty', p.amount
        from penalty_payments p join members m on m.id = p.member_id
        where m.group_id = $1 and p.source = 'cash' and p.paid_on >= $2 ${scoped}
    ) activity group by month_key, kind`, chartArgs);
    const monthlyOf = (kind: string) => monthlyActivity.filter(row => row.kind === kind);
    const transactionScope = u.role === 'member' ? 'and m.id = $2' : '';
    const transactions = await all(`select * from (
      select s.paid_on::text activity_date, 'saving' type, m.name member, s.amount, s.id
        from savings s join members m on m.id = s.member_id
        where m.group_id = $1 and s.voided_at is null ${transactionScope}
      union all
      select r.paid_on::text, 'repayment', m.name, r.amount, r.id
        from repayments r join loans l on l.id = r.loan_id join members m on m.id = l.member_id
        where m.group_id = $1 and r.voided_at is null ${transactionScope}
      union all
      select l.start_date::text, 'loan', m.name, l.amount, l.id
        from loans l join members m on m.id = l.member_id
        where m.group_id = $1 and l.status in ('approved', 'paid') ${transactionScope}
      union all
      select p.paid_on::text, 'penalty', m.name, p.amount, p.id
        from penalty_payments p join members m on m.id = p.member_id
        where m.group_id = $1 and p.source = 'cash' ${transactionScope}
    ) activity where activity_date is not null order by activity_date desc, id desc limit 100`,
    u.role === 'member' ? [u.groupId, u.memberId] : [u.groupId]);
    const chartByMonth = (positive: any[], negative: any[] = []) => {
      const values = new Map<string, number>();
      for (const row of positive) values.set(row.month_key, (values.get(row.month_key) || 0) + Number(row.amount));
      for (const row of negative) values.set(row.month_key, (values.get(row.month_key) || 0) - Number(row.amount));
      return monthKeys.map(key => ({ month: key, amount: values.get(key) || 0 }));
    };
    const interestTrend = chartByMonth(monthlyOf('interest'));
    const penalties = new Map(monthlyOf('penalty').map(row => [row.month_key, Number(row.amount)]));
    const settlements = await settlementHistory(u.groupId);
    const expenses = await all(`select id, amount, description, spent_on::text as date
      from expenses where group_id = $1 and voided_at is null order by spent_on desc, id desc`, [u.groupId]);
    const settlement = u.role === 'manager' && today() > g.s
      ? await cycleSettlement(u.groupId)
      : null;
    let managerStats;
    if (u.role === 'manager') {
      const r = await one(`select
        (select coalesce(sum(p.amount), 0) from penalty_payments p
          join members m on m.id = p.member_id
          where m.group_id = $1 and p.paid_on between $2 and $3) penalties,
        (select coalesce(sum(r.interest), 0) from repayments r
          join loans l on l.id = r.loan_id join members m on m.id = l.member_id
          where m.group_id = $1 and r.voided_at is null
            and r.paid_on between $2 and $3) interest,
        (select coalesce(sum(amount), 0) from expenses
          where group_id = $1 and voided_at is null and spent_on between $2 and $3) expenses`,
        [u.groupId, g.s, g.e]);
      managerStats = {
        penaltiesCollected: Number(r.penalties),
        penaltiesOwed: members.reduce((sum, m) => sum + (m.dues?.penalty ?? 0), 0),
        profit: Number(r.interest) + Number(r.penalties) - Number(r.expenses),
      };
    }
    return {
      user: u,
      me: { savings: await savingsOf(u.memberId, u.groupId), free: await freeOf(u.memberId, u.groupId) },
      people,
      asks,
      cycle: { start: g.s, end: g.e, months: info.months, month: info.month, maxMonths: info.maxMonths, nextStart: info.nextStart },
      settlement,
      settlements,
      expenses: expenses.map(row => ({ ...row, amount: Number(row.amount) })),
      group: { name: g.name, shareValue: sv, startShares: g.n, monthly: sv * g.n, pool, totalSavings: total, groupShares: toShares(total, sv).shares,
        loansNeedGuarantors: g.loansNeedGuarantors },
      dashboard: {
        manager: managerStats,
        totals: {
          savings: Number(summary.total_savings),
          shares: toShares(Number(summary.total_savings), sv).shares,
          outstandingLoans: loans.filter(l => l.status === 'approved').reduce((sum, l) => sum + Number(l.principalLeft || 0), 0),
          contributions: Number(summary.contributions),
          loansIssued: Number(summary.loans_issued),
          repayments: Number(summary.repayments),
          income: Number(summary.income),
        },
        savingsTrend: chartByMonth(monthlyOf('savings'), monthlyOf('deduction')),
        loansIssuedVsRepaid: {
          issued: chartByMonth(monthlyOf('loan')),
          repaid: chartByMonth(monthlyOf('repayment')),
        },
        income: monthKeys.map((key, i) => ({
          month: key,
          amount: interestTrend[i].amount + (penalties.get(key) || 0),
        })),
        transactions: transactions.map(row => ({
          date: row.activity_date,
          type: row.type,
          member: row.member,
          amount: Number(row.amount),
        })),
      },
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
        await tx.query('insert into savings (member_id, amount, paid_shares, paid_on) values ($1, $2, $3, $4)',
          [id, opening, shares, today()]);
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
      const now = (await planOf(p.id, u.groupId))(next);
      await db.query(`insert into share_changes (member_id, shares, from_month)
        select m.id, $2, $3 from members m where m.id = $1 and m.group_id = $4`,
      [p.id, now + whole(b.shares, 1000), next, u.groupId]);
    },
    // The manager sets how many shares a member saves every month, from next month.
    async setShares(u, b) {
      need(u.role === 'manager');
      const p = await person(u, b.memberId);
      need(p.id !== u.memberId, 'Nobody changes their own shares');
      need(Number((await group(u.groupId)).v) > 0, 'Set the value of a share first', 400);
      await db.query(`insert into share_changes (member_id, shares, from_month)
        select m.id, $2, $3 from members m where m.id = $1 and m.group_id = $4`,
      [p.id, whole(b.shares, 1000), addMonths(today(), 1).slice(0, 7), u.groupId]);
    },
    async penaltyPaid(u, b) {
      const p = await person(u, b.memberId);
      need(mayRecord(u, p));
      const d = await duesOf(await group(u.groupId), p.id, u.groupId);
      const amount = whole(b.amount);
      need(d && amount <= d.penalty, `Too much. Penalty left: RWF ${d ? d.penalty : 0}`, 400);
      await db.query(`insert into penalty_payments (member_id, amount, paid_on)
        select m.id, $2, $3 from members m where m.id = $1 and m.group_id = $4`, [p.id, amount, today(), u.groupId]);
    },
    async cycle(u, b) {
      need(u.role === 'manager');
      const start = dateText(b.start), end = dateText(b.end);
      need(end > start, 'End date must be after start date.', 400);
      await db.transaction(async (tx: any) => {
        const previous = await one('select cycle_start::text start, cycle_end::text end from groups where id = $1', [u.groupId], tx);
        if (previous.start !== start || previous.end !== end) {
          const overlap = await one(`select 1 from cycle_settlements
            where group_id = $1 and cycle_start <= $3 and cycle_end >= $2`,
          [u.groupId, start, end], tx);
          need(!overlap, 'A saving cycle cannot overlap a cycle that has already been closed.', 400);
        }
        const outside = await one(`select date::text date from (
          select s.paid_on date from savings s join members m on m.id = s.member_id
            where m.group_id = $1 and s.voided_at is null
          union all
          select p.paid_on from penalty_payments p join members m on m.id = p.member_id where m.group_id = $1
          union all
          select r.paid_on from repayments r join loans l on l.id = r.loan_id
            join members m on m.id = l.member_id where m.group_id = $1 and r.voided_at is null
          union all
          select d.taken_on from deductions d join members m on m.id = d.member_id where m.group_id = $1
          union all
          select b.bought_on from share_buys b join members m on m.id = b.member_id where m.group_id = $1
          union all
          select e.spent_on from expenses e where e.group_id = $1 and e.voided_at is null
        ) payments where (date < $2 or date > $3) and not exists (
          select 1 from cycle_settlements closed where closed.group_id = $1
            and payments.date between closed.cycle_start and closed.cycle_end
        ) order by date limit 1`, [u.groupId, start, end], tx);
        need(!outside, 'Cannot change the saving cycle because recorded payments would fall outside it.', 400);
        if (previous.start !== start || previous.end !== end) {
          await tx.query('update groups set cycle_start = $1, cycle_end = $2 where id = $3', [start, end, u.groupId]);
          await tx.query(`insert into audit_logs (user_id, action, record_type, record_id, old_values, new_values)
            values ($1, 'change_saving_cycle', 'group', $2, $3, $4)`,
          [u.id, u.groupId, JSON.stringify({ start: previous.start, end: previous.end }), JSON.stringify({ start, end })]);
        }
      });
    },
    async expense(u, b) {
      need(u.role === 'manager', 'Only the group manager can record expenses', 403);
      const date = dateText(b.date);
      need(date <= today(), 'An expense date cannot be in the future.', 400);
      const g = await group(u.groupId);
      need(date >= g.s && date <= g.e, 'Expense date must be inside the current cycle.', 400);
      const closed = await one(`select 1 from cycle_settlements
        where group_id = $1 and $2 between cycle_start and cycle_end`, [u.groupId, date]);
      need(!closed, 'Expenses cannot be added to a closed cycle.', 409);
      await db.query(`insert into expenses (group_id, amount, description, spent_on, recorded_by)
        values ($1, $2, $3, $4, $5)`,
      [u.groupId, whole(b.amount), text(b.description, 'an expense description'), date, u.id]);
    },
    // The manager corrects an expense in the current, open cycle. The old values are kept in the audit log.
    async editExpense(u, b) {
      need(u.role === 'manager', 'Only the group manager can edit expenses', 403);
      const id = whole(b.expenseId);
      const amount = whole(b.amount);
      const description = text(b.description, 'an expense description');
      const date = dateText(b.date);
      need(date <= today(), 'An expense date cannot be in the future.', 400);
      await db.transaction(async (tx: any) => {
        await tx.query('select id from groups where id = $1 for update', [u.groupId]);
        const old = await one(`select amount, description, spent_on::text as date
          from expenses where id = $1 and group_id = $2 and voided_at is null`, [id, u.groupId], tx);
        need(old, 'Expense not found', 404);
        const g = await group(u.groupId, tx);
        for (const day of [old.date, date]) {
          const closed = await one(`select 1 from cycle_settlements
            where group_id = $1 and $2 between cycle_start and cycle_end`, [u.groupId, day], tx);
          need(!closed, 'Expenses in a closed cycle cannot be changed.', 409);
          need(day >= g.s && day <= g.e, 'Expense date must be inside the current cycle.', 400);
        }
        await tx.query('update expenses set amount = $1, description = $2, spent_on = $3 where id = $4 and group_id = $5',
          [amount, description, date, id, u.groupId]);
        await tx.query(`insert into audit_logs (user_id, action, record_type, record_id, old_values, new_values)
          values ($1, 'edit_expense', 'expense', $2, $3, $4)`,
        [u.id, id, JSON.stringify({ amount: Number(old.amount), description: old.description, date: old.date }),
          JSON.stringify({ amount, description, date })]);
      });
    },
    // The manager removes an expense from the current, open cycle. The audit log keeps what was removed.
    async deleteExpense(u, b) {
      need(u.role === 'manager', 'Only the group manager can delete expenses', 403);
      const id = whole(b.expenseId);
      await db.transaction(async (tx: any) => {
        await tx.query('select id from groups where id = $1 for update', [u.groupId]);
        const old = await one(`select amount, description, spent_on::text as date
          from expenses where id = $1 and group_id = $2 and voided_at is null`, [id, u.groupId], tx);
        need(old, 'Expense not found', 404);
        const g = await group(u.groupId, tx);
        const closed = await one(`select 1 from cycle_settlements
          where group_id = $1 and $2 between cycle_start and cycle_end`, [u.groupId, old.date], tx);
        need(!closed, 'Expenses in a closed cycle cannot be changed.', 409);
        need(old.date >= g.s && old.date <= g.e, 'Expense date must be inside the current cycle.', 400);
        await tx.query('update expenses set voided_at = now() where id = $1 and group_id = $2', [id, u.groupId]);
        await tx.query(`insert into audit_logs (user_id, action, record_type, record_id, old_values, new_values)
          values ($1, 'delete_expense', 'expense', $2, $3, $4)`,
        [u.id, id, JSON.stringify({ amount: Number(old.amount), description: old.description, date: old.date }),
          JSON.stringify({})]);
      });
    },
    // The manager makes the last closed cycle active again: what closing wrote is taken back.
    async reopenCycle(u, b) {
      need(u.role === 'manager', 'Only the group manager can reopen a cycle', 403);
      await db.transaction(async (tx: any) => {
        await tx.query('select id from groups where id = $1 for update', [u.groupId]);
        const last = await one(`select id, cycle_start::text s, cycle_end::text e from cycle_settlements
          where group_id = $1 order by cycle_end desc, id desc limit 1`, [u.groupId], tx);
        need(last && Number(last.id) === whole(b.settlementId), 'Only the last closed cycle can be reopened', 409);
        const log = await one(`select new_values from audit_logs
          where action = 'close_cycle' and record_type = 'settlement' and record_id = $1`, [last.id], tx);
        need(log, 'This cycle was closed before reopening was supported.', 409);
        const undo = typeof log.new_values === 'string' ? JSON.parse(log.new_values) : log.new_values;
        const later = await one(`select 1 from (
            select s.paid_on as date from savings s join members m on m.id = s.member_id
              where m.group_id = $1 and s.voided_at is null
            union all select e.spent_on from expenses e where e.group_id = $1 and e.voided_at is null
          ) x where date > $2 limit 1`, [u.groupId, undo.end], tx);
        need(!later, 'Records were added after this cycle ended, so it cannot be reopened.', 409);
        for (const item of undo.loans.filter(Boolean)) {
          await tx.query('update repayments set voided_at = now() where id = $1', [item.repaymentId]);
          await tx.query('update pledges set amount = amount + $1 where loan_id = $2 and member_id = $3',
            [item.amount, item.loanId, item.memberId]);
          if (item.paidOff) await tx.query("update loans set status = 'approved' where id = $1", [item.loanId]);
        }
        for (const id of undo.penalties) await tx.query('delete from penalty_payments where id = $1', [id]);
        await tx.query('delete from cycle_settlement_payouts where settlement_id = $1', [last.id]);
        await tx.query('delete from cycle_settlements where id = $1 and group_id = $2', [last.id, u.groupId]);
        await tx.query('update groups set cycle_start = $1, cycle_end = $2 where id = $3', [last.s, undo.end, u.groupId]);
        await tx.query(`insert into audit_logs (user_id, action, record_type, record_id, old_values, new_values)
          values ($1, 'reopen_cycle', 'group', $2, $3, $4)`,
        [u.id, u.groupId, JSON.stringify({ settlementId: last.id, end: last.e }), JSON.stringify({ end: undo.end })]);
      });
    },
    async password(u, b) {
      const row = await one('select password_hash h from users where id = $1 and group_id = $2', [u.id, u.groupId]);
      need(matches(b.old, row.h), 'Old password is wrong', 400);
      await db.query('update users set password_hash = $1 where id = $2 and group_id = $3', [hash(b.password), u.id, u.groupId]);
    },
    async savings(u, b) {
      need(mayRecord(u, await person(u, b.memberId)));
      const amount = await shareAmount(u.groupId, b.amount);
      const shareValue = Number((await group(u.groupId)).v);
      await db.query(`insert into savings (member_id, amount, paid_shares, paid_on)
        select m.id, $2, $3, $4 from members m where m.id = $1 and m.group_id = $5`,
      [whole(b.memberId), amount, shareValue > 0 ? amount / shareValue : 0, today(), u.groupId]);
    },
    // The manager corrects a saving that was entered wrong. The old entry is voided and the new one
    // takes its place on the same day, so the penalty and the return are worked out again.
    async editSaving(u, b) {
      need(u.role === 'manager');
      await db.transaction(async (tx: any) => {
        await tx.query('select id from groups where id = $1 for update', [u.groupId]);
        const old = await savingOf(u, b.savingId, tx);
        const amount = await shareAmount(u.groupId, b.amount, tx);
        const shareValue = Number((await group(u.groupId, tx)).v);
        need(amount !== old.amount, 'This is the same amount', 400);
        await keepsLocked(old.member_id, u.groupId, (await savingsOf(old.member_id, u.groupId, tx)) - old.amount + amount, tx);
        await tx.query(`update savings set voided_at = now() where id = $1
          and exists (select 1 from members m where m.id = savings.member_id and m.group_id = $2)`, [old.id, u.groupId]);
        await tx.query(`insert into savings (member_id, amount, paid_shares, paid_on)
          select m.id, $2, $3, $4 from members m where m.id = $1 and m.group_id = $5`,
        [old.member_id, amount, shareValue > 0 ? amount / shareValue : 0, old.date, u.groupId]);
      });
    },
    async voidSaving(u, b) {
      need(u.role === 'manager');
      await db.transaction(async (tx: any) => {
        await tx.query('select id from groups where id = $1 for update', [u.groupId]);
        const old = await savingOf(u, b.savingId, tx);
        await keepsLocked(old.member_id, u.groupId, (await savingsOf(old.member_id, u.groupId, tx)) - old.amount, tx);
        await tx.query(`update savings set voided_at = now() where id = $1
          and exists (select 1 from members m where m.id = savings.member_id and m.group_id = $2)`, [old.id, u.groupId]);
      });
    },
    async loans(u, b) {
      need(may(u, 'requestLoan', u.memberId));
      const g = await group(u.groupId);
      const info = cycleInfo(g.s, today(), g.e);
      const months = whole(b.months, 60);
      need(months <= info.maxMonths,
        info.maxMonths ? `You can ask up to ${info.maxMonths} months now` : `Loans are closed until ${info.nextStart}`, 400);
      const amount = whole(b.amount);
      await db.transaction(async (tx: any) => {
        const current = await group(u.groupId, tx);
        const guarantors = current.loansNeedGuarantors ? [whole(b.g1), whole(b.g2)] : [];
        if (guarantors.length) {
          need(guarantors[0] !== guarantors[1] && guarantors.every(id => id !== u.memberId),
            'Pick 2 different guarantors, not yourself', 400);
        }
        for (const id of guarantors) {
          need(await one('select 1 from members where id = $1 and group_id = $2', [id, u.groupId], tx), 'Member not found', 404);
        }
        const pool = guarantors.length
          ? await poolOf(u, guarantors[0], guarantors[1], tx)
          : null;
        const over = pool != null && amount > pool;
        const reason = String(b.reason ?? '').trim();
        need(reason.length <= 100, 'Reason is too long (100 letters at most)', 400);
        need(!over || reason,
          `Too much. You and your guarantors can cover up to RWF ${pool}. To ask for more, write a reason. The treasurer checks it and the manager decides.`, 400);
        const l = await one(`insert into loans (member_id, amount, interest_rate, interest_type, months, over_limit, limit_amount, limit_reason)
          select m.id, $2, $3, 'reducing', $4, $5, $6, $7 from members m
          where m.id = $1 and m.group_id = $8 returning id`,
          [u.memberId, amount, g.r, months, over, pool, over ? reason : null, u.groupId], tx);
        for (const id of guarantors) await tx.query(`insert into guarantees (loan_id, member_id)
          select $1, m.id from members m where m.id = $2 and m.group_id = $3`, [l.id, id, u.groupId]);
      });
    },
    async agree(u, b) {
      const loanId = whole(b.loanId);
      await db.transaction(async (tx: any) => {
        const g = await one(`select g.status, l.status as loan from guarantees g
          join loans l on l.id = g.loan_id join members owner on owner.id = l.member_id
          where g.loan_id = $1 and g.member_id = $2 and owner.group_id = $3`, [loanId, u.memberId, u.groupId], tx);
        need(g && g.status === 'asked' && g.loan === 'pending');
        need((await freeOf(u.memberId, u.groupId, tx)) > 0, 'You have no free savings to guarantee with', 400);
        await tx.query(`update guarantees set status = 'agreed', decided_on = $3
          where loan_id = $1 and member_id = $2 and exists (
            select 1 from loans l join members owner on owner.id = l.member_id
            join members guarantor on guarantor.id = guarantees.member_id
            where l.id = guarantees.loan_id and owner.group_id = $4 and guarantor.group_id = owner.group_id)`,
        [loanId, u.memberId, today(), u.groupId]);
      });
    },
    async decline(u, b) {
      const loanId = whole(b.loanId);
      await db.transaction(async (tx: any) => {
        const g = await one(`select g.status, l.status as loan from guarantees g
          join loans l on l.id = g.loan_id join members owner on owner.id = l.member_id
          where g.loan_id = $1 and g.member_id = $2 and owner.group_id = $3`, [loanId, u.memberId, u.groupId], tx);
        need(g && g.status === 'asked' && g.loan === 'pending');
        await tx.query(`update guarantees set status = 'declined', decided_on = $3
          where loan_id = $1 and member_id = $2 and exists (
            select 1 from loans l join members owner on owner.id = l.member_id
            join members guarantor on guarantor.id = guarantees.member_id
            where l.id = guarantees.loan_id and owner.group_id = $4 and guarantor.group_id = owner.group_id)`,
        [loanId, u.memberId, today(), u.groupId]);
      });
    },
    async review(u, b) {
      const l = await loanOf(u, b.loanId);
      need(l.status === 'pending' && mayReview(u, await person(u, l.member_id)));
      need(await reviewable(l.id, u.groupId), 'Both guarantors must agree first', 400);
      await db.query(`update loans set status = 'reviewed', reviewed_by = $1 where id = $2 and exists (
        select 1 from members m where m.id = loans.member_id and m.group_id = $3)`, [u.id, l.id, u.groupId]);
    },
    async approve(u, b) {
      await db.transaction(async (tx: any) => {
        await tx.query('select id from groups where id = $1 for update', [u.groupId]);
        const l = await loanOf(u, b.loanId, tx);
        const borrower = await person(u, l.member_id, tx);
        need(l.status === 'reviewed' && mayApprove(u, borrower));
        need(await allAgreed(l.id, u.groupId, tx), 'A guarantor declined this loan.', 400);
        const current = await group(u.groupId, tx);
        const max = cycleInfo(current.s, today(), current.e).maxMonths;
        need(l.months <= max, `Too long for this month. Most allowed now: ${max} months. Reject it and ask again.`, 400);
        const cash = await availableCash(u.groupId, tx);
        need(Number(l.amount) <= cash, `Not enough group cash. Available: RWF ${cash}.`, 400);
        const gs = await all(`select g.member_id from guarantees g join members guarantor on guarantor.id = g.member_id
          where g.loan_id = $1 and guarantor.group_id = $2 and g.status = 'agreed' order by g.member_id`, [l.id, u.groupId], tx);
        const ids = [Number(l.member_id), ...gs.map((g: any) => Number(g.member_id))];
        const free: number[] = [];
        for (const id of ids) free.push(await freeOf(id, u.groupId, tx));
        // Above the limit only when the borrower asked for it. The manager judges and may break the rule.
        need(!gs.length || l.over_limit || Number(l.amount) <= free.reduce((a, c) => a + c, 0),
          'Savings no longer cover this loan. Reject it.', 400);
        const shares = lockShares(Number(l.amount), free);
        for (let i = 0; i < ids.length; i++) {
          await tx.query(`insert into pledges (loan_id, member_id, role, amount)
            select $1, m.id, $3, $4 from members m where m.id = $2 and m.group_id = $5`,
          [l.id, ids[i], i === 0 ? 'borrower' : 'guarantor', shares[i], u.groupId]);
        }
        await tx.query(`update loans set status = 'approved', approved_by = $1, start_date = $2 where id = $3 and exists (
          select 1 from members m where m.id = loans.member_id and m.group_id = $4)`,
        [u.id, today(), l.id, u.groupId]);
      });
    },
    async reject(u, b) {
      const l = await loanOf(u, b.loanId);
      const p = await person(u, l.member_id);
      need(l.status === 'reviewed' && mayApprove(u, p));
      await db.query(`update loans set status = 'rejected' where id = $1 and exists (
        select 1 from members m where m.id = loans.member_id and m.group_id = $2)`, [l.id, u.groupId]);
    },
    async charge(u, b) {
      const l = await loanOf(u, b.loanId);
      need(l.status === 'approved' && mayRecord(u, await person(u, l.member_id)));
      await db.query(`insert into charges (loan_id, amount, reason)
        select l.id, $2, $3 from loans l join members m on m.id = l.member_id
        where l.id = $1 and m.group_id = $4`, [l.id, whole(b.amount), text(b.reason, 'a reason'), u.groupId]);
    },
    async approveCharge(u, b) {
      const c = await one(`select c.* from charges c join loans l on l.id = c.loan_id
        join members m on m.id = l.member_id where c.id = $1 and m.group_id = $2`, [whole(b.chargeId), u.groupId]);
      need(c, 'Charge not found', 404);
      const l = await loanOf(u, c.loan_id);
      need(l.status === 'approved' && may(u, 'approveCharge', l.member_id));
      await db.query(`update charges set approved = true where id = $1 and exists (
        select 1 from loans l join members m on m.id = l.member_id
        where l.id = charges.loan_id and m.group_id = $2)`, [c.id, u.groupId]);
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
          select l.id, $2,$3,$4,$5,$6,$7 from loans l join members m on m.id = l.member_id
          where l.id = $1 and m.group_id = $8`,
        [l.id, amount, a.charges, a.interest, a.principal, a.excess, today(), u.groupId]);
        if (amount === s.total) await tx.query(`update loans set status = 'paid' where id = $1 and exists (
          select 1 from members m where m.id = loans.member_id and m.group_id = $2)`, [l.id, u.groupId]);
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
        if (u?.role === 'super_admin') return send(200, { user: u, isSuperAdmin: true });
        if (u) {
          await settleOverdue();
          return send(200, await state(u));
        }
        return send(200, { needsSetup: !(await one('select 1 from groups limit 1')) });
      }
      if (req.method === 'GET' && path === 'cycle/preview') {
        const u = await userOf(req);
        need(u, 'Please log in', 401);
        need(u.role === 'manager', 'Only the group manager can preview cycle payouts', 403);
        return send(200, await cycleSettlement(u.groupId));
      }
      if (req.method === 'GET' && path === 'admin-groups') {
        const u = await userOf(req);
        need(u?.role === 'super_admin', 'Not allowed', u ? 403 : 401);
        const groups = await all(`select g.id, g.name, g.status, g.subscription_expires_at::text as "subscriptionExpiresAt",
          u.phone as "managerPhone", m.name as "managerName"
          from groups g left join users u on u.group_id = g.id and u.role = 'manager'
          left join members m on m.id = u.member_id and m.group_id = g.id
          order by g.name, g.id`);
        return send(200, { groups });
      }
      if (req.method === 'PUT' && path === 'group/name') {
        const b = await body(req);
        need(!Object.hasOwn(b, 'group_id') && !Object.hasOwn(b, 'groupId'), 'group_id must not be sent in the request body', 400);
        const u = await userOf(req);
        need(u, 'Please log in', 401);
        need(u!.role === 'manager', 'Only the group manager can rename this group', 403);
        const name = groupName(b.name);
        const old = await one('select name from groups where id = $1', [u!.groupId]);
        need(old, 'Group not found', 404);
        await db.transaction(async (tx: any) => {
          await tx.query('update groups set name = $1 where id = $2', [name, u!.groupId]);
          await tx.query(`insert into audit_logs (user_id, action, record_type, record_id, old_values, new_values)
            values ($1, 'rename_group', 'group', $2, $3, $4)`,
            [u!.id, u!.groupId, JSON.stringify({ name: old.name }), JSON.stringify({ name })]);
        });
        return send(200, { name });
      }
      if (req.method === 'PUT' && path === 'group/loan-guarantors') {
        const b = await body(req);
        const u = await userOf(req);
        need(u, 'Please log in', 401);
        need(u!.role === 'manager', 'Only the group manager can change this setting', 403);
        need(typeof b.enabled === 'boolean', 'Choose whether loans need guarantors', 400);
        await db.query('update groups set loans_need_guarantors = $1 where id = $2', [b.enabled, u!.groupId]);
        return send(200, { loansNeedGuarantors: b.enabled });
      }
      if (req.method === 'PUT' && path === 'admin-group/name') {
        const b = await body(req);
        const u = await userOf(req);
        need(u?.role === 'super_admin', 'Not allowed', u ? 403 : 401);
        const id = whole(b.groupId);
        const name = groupName(b.name);
        const old = await one('select name from groups where id = $1', [id]);
        need(old, 'Group not found', 404);
        await db.transaction(async (tx: any) => {
          await tx.query('update groups set name = $1 where id = $2', [name, id]);
          await tx.query(`insert into audit_logs (user_id, action, record_type, record_id, old_values, new_values)
            values ($1, 'rename_group', 'group', $2, $3, $4)`,
            [u!.id, id, JSON.stringify({ name: old.name }), JSON.stringify({ name })]);
        });
        return send(200, { name });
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
          need(!(await one('select 1 from groups limit 1', [], tx)), 'Already set up');
          const g = await one(`insert into groups (name, interest_rate, interest_type, cycle_start, cycle_end, share_value, start_shares)
            values ($1, $2, 'reducing', $3, $4, $5, $6) returning id`,
          [text(b.group, 'a group name'), rate, start, addMonths(start, 11), value, startShares], tx);
          await addPerson(tx, g.id, b, 'manager', startShares);
        });
        return send(200, {});
      }
      if (path === 'register') {
        const name = text(b.group, 'a group name');
        const manager = { name: text(b.name, 'a manager name'), phone: text(b.phone, 'a phone number'), password: b.password };
        hash(manager.password);
        const g = await db.transaction(async (tx: any) => {
          const start = today();
          const created = await one(`insert into groups (name, interest_rate, interest_type, cycle_start, cycle_end, share_value, start_shares)
            values ($1, 2, 'reducing', $2, $3, 0, 0) returning id`, [name, start, addMonths(start, 11)], tx);
          await addPerson(tx, created.id, manager, 'manager', 0);
          return created;
        });
        const admin = await one('select id from users where group_id = $1 and phone = $2', [g.id, manager.phone]);
        return signIn(admin.id);
      }
      if (path === 'login') {
        await ensureSuperAdmin();
        const phone = String(b.phone ?? '').trim();
        const f = fails.get(phone);
        need(!f || f.n < 5 || f.until < Date.now(), 'Too many tries. Wait 15 minutes.', 429);
        const row = await one(`select u.id, u.password_hash h, u.role, g.status, g.subscription_expires_at::text
          from users u left join groups g on g.id = u.group_id where u.phone = $1`, [phone]);
        if (!row || !matches(b.password, row.h)) {
          fails.set(phone, { n: f && f.until > Date.now() ? f.n + 1 : 1, until: Date.now() + 900_000 });
          throw new Bad('Wrong phone or password', 401);
        }
        if (row.role !== 'super_admin') unavailableGroup(row);
        fails.delete(phone);
        return signIn(row.id);
      }
      if (path === 'logout') {
        sessions.delete(token(req));
        return send(200, {});
      }
      const u = await userOf(req);
      need(u, 'Please log in', 401);
      if (path === 'cycle/close') {
        need(u!.role === 'manager', 'Only the group manager can close the cycle', 403);
        const id = await db.transaction(async (tx: any) => {
          await tx.query('select id from groups where id = $1 for update', [u!.groupId]);
          const preview = await cycleSettlement(u!.groupId, tx);
          need(!preview.closed, 'This cycle has already been closed.', 409);
          need(preview.canClose, preview.chargeWarning ?? 'Cycle charges cannot be allocated.', 409);
          const settlement = await one(`insert into cycle_settlements
            (group_id, cycle_start, cycle_end, closed_by, cash_available, total_savings, total_profit,
              total_profit_charges, system_subscription_charge, manager_reward_charge, treasurer_reward_charge,
              total_deductions, total_payout, cash_difference, rounding_difference, cash_shortfall, unallocated_profit)
            values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id`,
          [u!.groupId, preview.start, preview.end, u!.id, preview.cashAvailable, preview.totalSavings,
            preview.totalProfit, preview.totalProfitCharges, ...CYCLE_PROFIT_CHARGES.map(charge => charge.amount),
            preview.totalDeductions, preview.totalPayout, preview.cashDifference, preview.roundingDifference,
            preview.cashShortfall, preview.unallocatedProfit], tx);
          const undo = { end: '', loans: [] as any[], penalties: [] as number[] };
          for (const payout of preview.payouts) {
            let loanDeduction = payout.loanDeduction;
            const loans = await all(`select l.id, l.member_id, m.group_id, l.amount, l.interest_rate, l.months,
                l.status, l.start_date::text as start_date
              from loans l join members m on m.id = l.member_id
              where m.group_id = $1 and l.member_id = $2 and l.status = 'approved' order by l.id`,
            [u!.groupId, payout.id], tx);
            for (const loan of loans) {
              if (loanDeduction <= 0) break;
              const amount = Math.min(loanDeduction, (await stmt(loan, tx)).total);
              if (amount > 0) undo.loans.push(await settleLoanFromPayout(tx, loan, payout.id, amount));
              loanDeduction -= amount;
            }
            need(loanDeduction === 0, 'Loan balances changed while closing the cycle.', 409);
            if (payout.penaltyDeduction > 0) {
              const fine = await one(`insert into penalty_payments (member_id, amount, paid_on, source)
                select m.id, $2, $3, 'settlement' from members m
                where m.id = $1 and m.group_id = $4 returning id`,
              [payout.id, payout.penaltyDeduction, today(), u!.groupId], tx);
              undo.penalties.push(fine.id);
            }
            await tx.query(`insert into cycle_settlement_payouts
              (settlement_id, member_id, paid_shares, savings, profit, profit_charge, role_reward,
                deductions, loan_deduction, penalty_deduction, amount, remaining_debt, cash_reduction)
              values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [settlement.id, payout.id, payout.shares, payout.savings, payout.profit, payout.charge,
              payout.roleReward, payout.deductions, payout.loanDeduction, payout.penaltyDeduction,
              payout.amount, payout.remainingDebt, payout.cashReduction], tx);
          }
          const before = await group(u!.groupId, tx);
          if (before.e !== preview.end) {
            await tx.query('update groups set cycle_end = $1 where id = $2', [preview.end, u!.groupId]);
            await tx.query(`insert into audit_logs (user_id, action, record_type, record_id, old_values, new_values)
              values ($1, 'close_cycle_early', 'group', $2, $3, $4)`,
            [u!.id, u!.groupId, JSON.stringify({ end: before.e }), JSON.stringify({ end: preview.end })]);
          }
          undo.end = before.e;
          await tx.query(`insert into audit_logs (user_id, action, record_type, record_id, old_values, new_values)
            values ($1, 'close_cycle', 'settlement', $2, $3, $4)`,
          [u!.id, settlement.id, JSON.stringify({}), JSON.stringify(undo)]);
          return settlement.id;
        });
        return send(200, { settlementId: id });
      }
      if (path === 'admin-group') {
        need(u!.role === 'super_admin');
        const id = whole(b.groupId);
        const status = text(b.status, 'a group status');
        need(status === 'active' || status === 'suspended', 'Pick active or suspended', 400);
        const expires = b.subscriptionExpiresAt ? dateText(b.subscriptionExpiresAt) : null;
        const name = Object.hasOwn(b, 'name') ? groupName(b.name) : null;
        const old = await one('select name, status, subscription_expires_at::text as expires from groups where id = $1', [id]);
        need(old, 'Group not found', 404);
        const updated = await one(`update groups set name = coalesce($1, name),
          status = $2, subscription_expires_at = $3
          where id = $4 returning id`, [name, status, expires, id]);
        need(updated, 'Group not found', 404);
        await db.query(`insert into audit_logs (user_id, action, record_type, record_id, old_values, new_values)
          values ($1, 'update_group', 'group', $2, $3, $4)`,
          [u!.id, id, JSON.stringify({ name: old.name, status: old.status, subscriptionExpiresAt: old.expires }),
            JSON.stringify({ name: name ?? old.name, status, subscriptionExpiresAt: expires })]);
        return send(200, {});
      }
      if (path === 'reset-password') {
        need(u!.role === 'manager' || u!.role === 'super_admin');
        const phone = text(b.phone, 'a phone number');
        const user = u!.role === 'super_admin'
          ? await one("select id from users where phone = $1 and role <> 'super_admin'", [phone])
          : await one("select id from users where phone = $1 and group_id = $2 and role <> 'super_admin'", [phone, u!.groupId]);
        need(user, 'User not found in your group', 404);
        await db.query('update users set password_hash = $1 where id = $2', [hash(b.password), user.id]);
        return send(200, {});
      }
      if (path === 'limit') {
        need(may(u!, 'requestLoan', u!.memberId));
        const g = await group(u!.groupId);
        const limit = g.loansNeedGuarantors ? await poolOf(u!, whole(b.g1), whole(b.g2)) : null;
        return send(200, { limit });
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
