import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';
import { createApp, migrate } from './app';

test('cycle share-out is manager-only, accounts for paid shares and expenses, caps cash, and closes once', async () => {
  const db = new PGlite();
  await migrate(db);
  let currentDay = '2027-01-01';
  const server = createApp(db, 'code', () => currentDay);
  await new Promise<void>(done => server.listen(0, done));
  const url = `http://localhost:${(server.address() as any).port}/api/`;
  const call = async (path: string, data?: object, cookie = '', method = data ? 'POST' : 'GET') => {
    const response = await fetch(url + path, {
      method,
      headers: { ...(data ? { 'content-type': 'application/json' } : {}), cookie },
      body: data ? JSON.stringify(data) : undefined,
    });
    return {
      status: response.status,
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? cookie,
      body: await response.json() as any,
    };
  };
  try {
    await call('setup', {
      code: 'code', group: 'Settlement Group', rate: 2, value: 100, startShares: 1,
      start: '2027-01-01', name: 'Manager', phone: '1', password: 'password1',
    });
    const manager = (await call('login', { phone: '1', password: 'password1' })).cookie;
    expect((await call('cycle', { start: '2027-01-01', end: '2027-06-30' }, manager)).status).toBe(200);
    expect((await call('members', { name: 'Alice', phone: '2', role: 'treasurer', shares: 1, password: 'password1' }, manager)).status).toBe(200);
    expect((await call('members', { name: 'Bob', phone: '3', role: 'member', shares: 2, password: 'password1' }, manager)).status).toBe(200);
    const managerMember = Number((await db.query(`select id from members where phone = '1'`)).rows[0].id);
    const alice = Number((await db.query(`select id from members where phone = '2'`)).rows[0].id);
    const bob = Number((await db.query(`select id from members where phone = '3'`)).rows[0].id);
    const treasurer = (await call('login', { phone: '2', password: 'password1' })).cookie;

    for (const day of ['2027-02-01', '2027-03-01', '2027-04-01']) {
      currentDay = day;
      expect((await call('savings', { memberId: alice, amount: 100 }, manager)).status).toBe(200);
      expect((await call('savings', { memberId: bob, amount: 200 }, treasurer)).status).toBe(200);
    }
    for (const day of ['2027-05-01']) {
      currentDay = day;
      expect((await call('savings', { memberId: alice, amount: 100 }, manager)).status).toBe(200);
    }
    currentDay = '2027-06-01';
    expect((await call('savings', { memberId: managerMember, amount: 100 }, treasurer)).status).toBe(200);
    currentDay = '2027-06-30';
    expect((await call('expense', { date: currentDay, amount: 1, description: 'Room rental' }, manager)).status).toBe(200);
    expect((await call('expense', { date: currentDay, amount: 1, description: 'Room rental' }, treasurer)).status).toBe(403);
    await db.query(`insert into penalty_payments (member_id, amount, paid_on) values ($1, 102, $2)`, [alice, currentDay]);
    const loan = await db.query(`insert into loans (member_id, amount, interest_rate, interest_type, months)
      values ($1, 700, 0, 'reducing', 1) returning id`, [alice]);
    await db.query(`update loans set status = 'reviewed', reviewed_by = 1 where id = $1`, [loan.rows[0].id]);
    await db.query(`update loans set status = 'approved', approved_by = 1, start_date = '2027-06-01'
      where id = $1`, [loan.rows[0].id]);

    expect((await call('cycle/preview', undefined, manager)).status).toBe(400);
    currentDay = '2027-07-01';
    expect((await call('cycle/preview', undefined, treasurer)).status).toBe(403);
    expect((await call('cycle/close', {}, treasurer)).status).toBe(403);
    const preview = await call('cycle/preview', undefined, manager);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({
      canClose: false,
      totalProfit: 101,
      totalProfitCharges: 0,
    });
    expect(preview.body.chargeWarning).toContain('15,000 RWF');
    expect((await call('cycle/close', {}, manager)).status).toBe(409);
    expect(Number((await db.query('select count(*) count from cycle_settlements')).rows[0].count)).toBe(0);
    expect(Number((await db.query('select sum(amount) amount from savings')).rows[0].amount)).toBe(1400);

    await db.query(`insert into penalty_payments (member_id, amount, paid_on) values ($1, 15000, '2027-06-30')`, [alice]);
    const fundedPreview = await call('cycle/preview', undefined, manager);
    expect(fundedPreview.body).toMatchObject({
      canClose: true,
      totalSavings: 1400,
      totalProfit: 15101,
      totalProfitCharges: 15000,
      netProfit: 101,
      cashAvailable: 10801,
      totalPayout: 10655,
      cashDifference: 146,
      cashShortfall: 0,
      roundingDifference: 0,
    });
    const managerPayout = fundedPreview.body.payouts.find((p: any) => p.id === managerMember);
    const alicePayout = fundedPreview.body.payouts.find((p: any) => p.id === alice);
    const bobPayout = fundedPreview.body.payouts.find((p: any) => p.id === bob);
    expect(managerPayout).toMatchObject({
      shares: 1, grossProfit: 1079, charge: 1072, netProfit: 7,
      roleReward: 5000, savings: 100, penaltyDeduction: 110, amount: 4997,
    });
    expect(alicePayout).toMatchObject({
      shares: 5, grossProfit: 5393, charge: 5357, netProfit: 36, savings: 500,
      roleReward: 5000, loanDeduction: 700, penaltyDeduction: 5, amount: 4831, remainingDebt: 0,
    });
    expect(bobPayout).toMatchObject({
      shares: 8, grossProfit: 8629, charge: 8571, netProfit: 58, savings: 800,
      roleReward: 0, penaltyDeduction: 31, amount: 827,
    });
    expect(managerPayout.sharePercent).toBeCloseTo(100 / 14, 8);
    expect(alicePayout.sharePercent).toBeCloseTo(500 / 14, 8);
    expect(bobPayout.sharePercent).toBeCloseTo(800 / 14, 8);
    expect(fundedPreview.body.payouts.reduce((sum: number, p: any) => sum + p.charge, 0)).toBe(15000);
    expect(fundedPreview.body.payouts.reduce((sum: number, p: any) => sum + p.netProfit, 0)).toBe(101);
    expect(fundedPreview.body.payouts.reduce((sum: number, p: any) => sum + p.roleReward, 0)).toBe(10000);

    await db.query(`update users set role = 'member' where phone = '2'`);
    const noTreasurerPreview = await call('cycle/preview', undefined, manager);
    expect(noTreasurerPreview.body.canClose).toBe(false);
    expect(noTreasurerPreview.body.chargeWarning).toContain('Assign a treasurer');
    expect((await call('cycle/close', {}, manager)).status).toBe(409);
    await db.query(`update users set role = 'treasurer' where phone = '2'`);

    expect((await call('cycle/close', {}, manager)).status).toBe(200);
    expect((await call('cycle/close', {}, manager)).status).toBe(409);
    const closed = await call('cycle/preview', undefined, manager);
    expect(closed.status).toBe(200);
    expect(closed.body.closed).toBe(true);
    expect(closed.body.payouts.find((p: any) => p.id === bob).amount).toBe(827);
    expect(closed.body.payouts.find((p: any) => p.id === alice).charge).toBe(5357);
    expect(closed.body.payouts.find((p: any) => p.id === managerMember).roleReward).toBe(5000);
    expect(Number((await db.query(`select sum(amount) amount from repayments
      where loan_id = $1 and source = 'settlement'`, [loan.rows[0].id])).rows[0].amount)).toBe(700);
    expect((await call('state', undefined, manager)).body.members.find((m: any) => m.id === alice).savings).toBe(500);
    expect((await call('cycle', { start: '2027-07-01', end: '2027-12-31' }, manager)).status).toBe(200);
    const state = await call('state', undefined, treasurer);
    expect(state.body.settlements).toHaveLength(1);
    expect(state.body.settlements[0].payouts).toHaveLength(3);
    expect(state.body.cycle).toMatchObject({ start: '2027-07-01', end: '2027-12-31' });
  } finally {
    server.close();
    await db.close();
  }
}, 60_000);
