import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';
import { createApp, migrate } from './app';

async function fixture(today = () => '2026-03-10') {
  const db = new PGlite();
  await migrate(db);
  const server = createApp(db, 'code', today);
  await new Promise<void>(done => server.listen(0, done));
  const url = `http://localhost:${(server.address() as any).port}/api/`;
  const call = async (path: string, data?: object, cookie = '') => {
    const response = await fetch(url + path, {
      method: data ? 'POST' : 'GET',
      headers: { ...(data ? { 'content-type': 'application/json' } : {}), cookie },
      body: data && JSON.stringify(data),
    });
    return {
      status: response.status,
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? cookie,
      body: await response.json() as any,
    };
  };
  return { db, server, call };
}

test('a group cannot read or modify another group financial records', async () => {
  const { db, server, call } = await fixture();
  const a = await call('register', { group: 'Group A', name: 'Manager A', phone: '100', password: 'password1' });
  const b = await call('register', { group: 'Group B', name: 'Manager B', phone: '200', password: 'password1' });
  expect((await call('reset-password', { phone: '202', password: 'intruder1' }, a.cookie)).status).toBe(404);
  await call('shares', { value: 1000, startShares: 1 }, a.cookie);
  await call('shares', { value: 1000, startShares: 1 }, b.cookie);
  await call('members', { name: 'Treasurer B', phone: '201', password: 'password1', shares: 1, role: 'treasurer' }, b.cookie);
  await call('members', { name: 'Borrower B', phone: '202', password: 'password1', shares: 1, role: 'member' }, b.cookie);
  await call('members', { name: 'Guarantor B1', phone: '203', password: 'password1', shares: 1, role: 'member' }, b.cookie);
  await call('members', { name: 'Guarantor B2', phone: '204', password: 'password1', shares: 1, role: 'member' }, b.cookie);

  const bState = await call('state', undefined, b.cookie);
  const borrower = bState.body.members.find((m: any) => m.name === 'Borrower B');
  const g1 = bState.body.members.find((m: any) => m.name === 'Guarantor B1');
  const g2 = bState.body.members.find((m: any) => m.name === 'Guarantor B2');
  const treasurer = (await call('login', { phone: '201', password: 'password1' })).cookie;
  const borrowerSession = (await call('login', { phone: '202', password: 'password1' })).cookie;
  const guarantor1 = (await call('login', { phone: '203', password: 'password1' })).cookie;
  const guarantor2 = (await call('login', { phone: '204', password: 'password1' })).cookie;
  await call('loans', { amount: 1000, months: 1, g1: g1.id, g2: g2.id }, borrowerSession);
  await call('agree', { loanId: 1 }, guarantor1);
  await call('agree', { loanId: 1 }, guarantor2);
  await call('review', { loanId: 1 }, treasurer);
  await call('approve', { loanId: 1 }, b.cookie);
  await call('charge', { loanId: 1, amount: 10, reason: 'Late fee' }, treasurer);
  await call('approveCharge', { chargeId: 1 }, b.cookie);
  await call('repay', { loanId: 1, amount: 10 }, treasurer);

  const aState = await call('state', undefined, a.cookie);
  expect(aState.body.group.name).toBe('Group A');
  expect(JSON.stringify(aState.body)).not.toContain('Group B');
  expect(JSON.stringify(aState.body)).not.toContain('Borrower B');
  expect(aState.body.loans).toHaveLength(0);
  expect(aState.body.dashboard.totals.savings).toBe(aState.body.group.totalSavings);
  expect(aState.body.dashboard.totals.savings).not.toBe(bState.body.dashboard.totals.savings);
  expect(JSON.stringify(aState.body.dashboard)).not.toContain('Borrower B');

  const bSavingId = borrower.entries[0].id;
  for (const [path, data] of [
    ['members', { name: 'Intruder', phone: '999', password: 'password1', shares: 1 }],
    ['savings', { memberId: borrower.id, amount: 1000 }],
    ['setShares', { memberId: borrower.id, shares: 5 }],
    ['moreShares', { memberId: borrower.id, shares: 1 }],
    ['editSaving', { savingId: bSavingId, amount: 2000 }],
    ['voidSaving', { savingId: bSavingId }],
    ['review', { loanId: 1 }],
    ['approve', { loanId: 1 }],
    ['reject', { loanId: 1 }],
    ['charge', { loanId: 1, amount: 50, reason: 'Intrusion' }],
    ['repay', { loanId: 1, amount: 10 }],
    ['approveCharge', { chargeId: 1 }],
  ] as [string, object][]) {
    expect((await call(path, data, a.cookie)).status).not.toBe(200);
  }

  expect(Number((await db.query('select count(*) c from members where group_id = 2')).rows[0].c)).toBe(5);
  expect(Number((await db.query('select amount from savings where id = $1', [bSavingId])).rows[0].amount)).toBe(1000);
  expect(Number((await db.query('select shares from members where id = $1', [borrower.id])).rows[0].shares)).toBe(1);
  expect(Number((await db.query('select count(*) c from repayments where loan_id = 1')).rows[0].c)).toBe(1);
  expect(Number((await db.query('select count(*) c from charges where loan_id = 1')).rows[0].c)).toBe(1);
  const updatedB = await call('state', undefined, b.cookie);
  expect(updatedB.body.dashboard.totals.loansIssued).toBe(1000);
  expect(updatedB.body.dashboard.totals.repayments).toBe(10);
  expect(updatedB.body.dashboard.savingsTrend.find((month: any) => month.month === '2026-03').amount)
    .toBe(updatedB.body.dashboard.totals.savings);
  expect(updatedB.body.dashboard.loansIssuedVsRepaid.issued.find((month: any) => month.month === '2026-03').amount).toBe(1000);
  expect(updatedB.body.dashboard.loansIssuedVsRepaid.repaid.find((month: any) => month.month === '2026-03').amount).toBe(10);
  expect(aState.body.dashboard.totals.loansIssued).toBe(0);
  expect(aState.body.dashboard.totals.repayments).toBe(0);
  server.close();
});

test('a member dashboard contains only that member’s transactions and totals', async () => {
  const { server, call } = await fixture();
  try {
    const manager = await call('register', { group: 'Group A', name: 'Manager A', phone: '100', password: 'password1' });
    await call('shares', { value: 1000, startShares: 1 }, manager.cookie);
    await call('members', { name: 'Treasurer', phone: '101', password: 'password1', shares: 1, role: 'treasurer' }, manager.cookie);
    await call('members', { name: 'Member A', phone: '102', password: 'password1', shares: 1, role: 'member' }, manager.cookie);
    await call('members', { name: 'Member B', phone: '103', password: 'password1', shares: 1, role: 'member' }, manager.cookie);

    const state = await call('state', undefined, manager.cookie);
    const memberA = state.body.members.find((member: any) => member.name === 'Member A');
    const memberB = state.body.members.find((member: any) => member.name === 'Member B');
    const treasurer = (await call('login', { phone: '101', password: 'password1' })).cookie;
    const memberSession = (await call('login', { phone: '102', password: 'password1' })).cookie;
    await call('savings', { memberId: memberA.id, amount: 1000 }, treasurer);
    await call('savings', { memberId: memberB.id, amount: 3000 }, treasurer);

    const ownState = await call('state', undefined, memberSession);
    expect(ownState.body.dashboard.transactions.length).toBe(2);
    expect(ownState.body.dashboard.transactions.every((transaction: any) => transaction.member === 'Member A')).toBe(true);
    expect(ownState.body.dashboard.totals.savings).toBe(2000);
    expect(ownState.body.dashboard.totals.contributions).toBe(2000);
    expect(JSON.stringify(ownState.body.dashboard)).not.toContain('Member B');
  } finally {
    server.close();
  }
});

test('super-admin manages subscriptions and password resets; unavailable groups are blocked', async () => {
  const priorPhone = process.env.SUPER_ADMIN_PHONE;
  const priorPassword = process.env.SUPER_ADMIN_PASSWORD;
  process.env.SUPER_ADMIN_PHONE = '900';
  process.env.SUPER_ADMIN_PASSWORD = 'adminpass1';
  const { server, call } = await fixture();
  try {
    const manager = await call('register', { group: 'A Group', name: 'Manager', phone: '901', password: 'password1' });
    const admin = await call('login', { phone: '900', password: 'adminpass1' });
    expect(admin.status).toBe(200);
    expect((await call('admin-groups', undefined, admin.cookie)).body.groups).toHaveLength(1);

    expect((await call('admin-group', {
      groupId: 1, status: 'suspended', subscriptionExpiresAt: '',
    }, admin.cookie)).status).toBe(200);
    const suspended = await call('state', undefined, manager.cookie);
    expect(suspended.status).toBe(403);
    expect(suspended.body.error).toContain('suspended');
    expect((await call('login', { phone: '901', password: 'password1' })).body.error).toContain('suspended');

    await call('admin-group', { groupId: 1, status: 'active', subscriptionExpiresAt: '2026-03-09' }, admin.cookie);
    expect((await call('login', { phone: '901', password: 'password1' })).body.error).toContain('subscription has expired');
    await call('admin-group', { groupId: 1, status: 'active', subscriptionExpiresAt: '' }, admin.cookie);
    expect((await call('state', undefined, manager.cookie)).status).toBe(200);

    expect((await call('reset-password', { phone: '901', password: 'newpass123' }, manager.cookie)).status).toBe(200);
    expect((await call('login', { phone: '901', password: 'password1' })).status).toBe(401);
    expect((await call('login', { phone: '901', password: 'newpass123' })).status).toBe(200);

    expect((await call('reset-password', { phone: '901', password: 'newpass123' }, admin.cookie)).status).toBe(200);
    expect((await call('login', { phone: '901', password: 'password1' })).status).toBe(401);
    expect((await call('login', { phone: '901', password: 'newpass123' })).status).toBe(200);
  } finally {
    server.close();
    if (priorPhone === undefined) delete process.env.SUPER_ADMIN_PHONE;
    else process.env.SUPER_ADMIN_PHONE = priorPhone;
    if (priorPassword === undefined) delete process.env.SUPER_ADMIN_PASSWORD;
    else process.env.SUPER_ADMIN_PASSWORD = priorPassword;
  }
});
