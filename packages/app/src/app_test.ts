import { PGlite } from '@electric-sql/pglite';
import { randomBytes, scryptSync } from 'node:crypto';
import { expect, test } from 'vitest';
import { createApp, migrate } from './app';

test('migration preserves an existing group, login, and financial data', async () => {
  const db = new PGlite();
  await db.exec('create table migrations (name text primary key)');
  const names = ['001_init.sql', '002_users.sql', '003_loan_flow.sql', '004_cycles.sql', '005_guarantees.sql',
    '006_limits.sql', '007_shares.sql', '008_share_buys.sql', '009_member_shares.sql', '010_share_changes.sql'];
  for (const name of names) {
    const sql = await (await import('node:fs/promises')).readFile(new URL(`../../db/src/${name}`, import.meta.url), 'utf8');
    await db.exec(sql);
    await db.query('insert into migrations (name) values ($1)', [name]);
  }
  const salt = randomBytes(16).toString('hex');
  const password = `${salt}:${scryptSync('password1', salt, 32).toString('hex')}`;
  await db.exec(`
    insert into groups (name, interest_rate, interest_type, cycle_start, share_value, start_shares)
      values ('Existing Group', 2, 'reducing', '2026-03-01', 1000, 1);
    insert into members (group_id, name, phone, joined_on, shares)
      values (1, 'Existing Manager', '300', '2026-03-01', 1);
  `);
  await db.query(`insert into users (group_id, member_id, phone, password_hash, role)
    values (1, 1, '300', $1, 'manager')`, [password]);
  await db.exec('insert into savings (member_id, amount) values (1, 12000)');
  await db.exec(`insert into loans (member_id, amount, interest_rate, interest_type, months)
    values (1, 4500, 2, 'reducing', 10)`);
  await db.exec("update loans set status = 'rejected' where id = 1");
  await migrate(db);

  const server = createApp(db, 'code');
  await new Promise<void>(done => server.listen(0, done));
  const url = `http://localhost:${(server.address() as any).port}/api/`;
  const login = await fetch(url + 'login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone: '300', password: 'password1' }),
  });
  const state = await (await fetch(url + 'state', { headers: { cookie: login.headers.get('set-cookie')?.split(';')[0] ?? '' } })).json() as any;
  expect(login.status).toBe(200);
  expect(state.group.name).toBe('Existing Group');
  expect(state.user.role).toBe('manager');
  expect(state.members[0].savings).toBe(12000);
  expect((await db.query('select amount, status from loans where id = 1')).rows[0]).toMatchObject({ amount: 4500, status: 'rejected' });
  server.close();
}, 20_000);

test('new groups register and group names are private', async () => {
  const db = new PGlite();
  await migrate(db);
  const server = createApp(db, 'code');
  await new Promise<void>(done => server.listen(0, done));
  const url = `http://localhost:${(server.address() as any).port}/api/`;

  expect((await fetch(url + 'group-name')).status).toBe(404);
  const registration = await fetch(url + 'register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ group: 'GIRUBUKIRE', name: 'Manager', phone: '1', password: 'password1', role: 'super_admin' }),
  });
  expect(registration.status).toBe(200);
  const publicState = await (await fetch(url + 'state')).json() as any;
  expect(publicState.group).toBeUndefined();
  const state = await (await fetch(url + 'state', {
    headers: { cookie: registration.headers.get('set-cookie')?.split(';')[0] ?? '' },
  })).json() as any;
  expect(state.group.name).toBe('GIRUBUKIRE');
  expect(state.user.role).toBe('manager');
  const page = await fetch(url.replace('/api/', '/'));
  expect(await page.text()).toContain('Ikimina Pro');
  server.close();
});

test('saving cycles are manager-only, range-validated, and cannot exclude recorded payments', async () => {
  const db = new PGlite();
  await migrate(db);
  const server = createApp(db, 'code', () => '2027-01-10');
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
  await call('setup', {
    code: 'code', group: 'Cycle Group', rate: 2, value: 1000, startShares: 1,
    start: '2027-01-01', name: 'Manager', phone: '1', password: 'password1',
  });
  const manager = await call('login', { phone: '1', password: 'password1' });
  expect((await call('state', undefined, manager.cookie)).body.cycle).toMatchObject({ start: '2027-01-01', end: '2027-12-01', months: 12 });
  expect((await call('cycle', { start: '2027-01-01', end: '2027-01-01' }, manager.cookie)).status).toBe(400);
  expect((await call('cycle', { start: '2027-01-01', end: '2027-06-30' }, manager.cookie)).status).toBe(200);
  expect((await call('state', undefined, manager.cookie)).body.cycle.months).toBe(6);
  await db.query(`insert into savings (member_id, amount, paid_on) values (1, 1000, '2027-04-01')`);
  const excluded = await call('cycle', { start: '2027-01-01', end: '2027-03-31' }, manager.cookie);
  expect(excluded.status).toBe(400);
  expect(excluded.body.error).toContain('recorded payments would fall outside it');
  expect((await call('members', { name: 'Member', phone: '2', shares: 1, password: 'password1', role: 'member' }, manager.cookie)).status).toBe(200);
  const member = await call('login', { phone: '2', password: 'password1' });
  expect((await call('cycle', { start: '2027-01-01', end: '2027-06-30' }, member.cookie)).status).toBe(403);
  server.close();
});

test('group names are restricted by role and validated', async () => {
  const db = new PGlite();
  await migrate(db);
  const server = createApp(db, 'code');
  await new Promise<void>(done => server.listen(0, done));
  const url = `http://localhost:${(server.address() as any).port}/api/`;
  const call = async (path: string, method = 'GET', data?: object, cookie = '') => {
    const r = await fetch(url + path, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: data ? JSON.stringify(data) : undefined,
    });
    return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '', body: await r.json() as any };
  };

  await call('register', 'POST', { group: 'First Group', name: 'First Manager', phone: '101', password: 'password1' });
  await call('register', 'POST', { group: 'Second Group', name: 'Second Manager', phone: '202', password: 'password1' });
  const firstLogin = await call('login', 'POST', { phone: '101', password: 'password1' });
  const firstCookie = firstLogin.cookie;
  const secondLogin = await call('login', 'POST', { phone: '202', password: 'password1' });
  const secondCookie = secondLogin.cookie;

  expect((await call('shares', 'POST', { value: 1000, startShares: 1 }, firstCookie)).status).toBe(200);
  expect((await call('members', 'POST', { name: 'First Member', phone: '303', password: 'password1', role: 'member', shares: 1 }, firstCookie)).status).toBe(200);
  const memberLogin = await call('login', 'POST', { phone: '303', password: 'password1' });
  const memberCookie = memberLogin.cookie;

  expect((await call('group/name', 'PUT', { name: 'Renamed First', group_id: 2 }, firstCookie)).status).toBe(400);
  expect((await call('group/name', 'PUT', { name: ' ' }, firstCookie)).status).toBe(400);
  expect((await call('group/name', 'PUT', { name: 'A' }, firstCookie)).status).toBe(400);
  expect((await call('group/name', 'PUT', { name: 'x'.repeat(61) }, firstCookie)).status).toBe(400);
  expect((await call('group/name', 'PUT', { name: 'Second Member Rename' }, memberCookie)).status).toBe(403);

  const renamed = await call('group/name', 'PUT', { name: '  Renamed First  ' }, firstCookie);
  expect(renamed.status).toBe(200);
  expect(renamed.body.name).toBe('Renamed First');
  expect((await call('state', 'GET', undefined, firstCookie)).body.group.name).toBe('Renamed First');

  expect((await call('group/name', 'PUT', { name: 'Second Rename' }, secondCookie)).status).toBe(200);
  expect((await call('state', 'GET', undefined, firstCookie)).body.group.name).toBe('Renamed First');
  expect((await call('state', 'GET', undefined, secondCookie)).body.group.name).toBe('Second Rename');

  const salt = randomBytes(16).toString('hex');
  const password = `${salt}:${scryptSync('password1', salt, 32).toString('hex')}`;
  await db.query(`insert into users (group_id, member_id, phone, password_hash, role)
    values (null, null, '999', $1, 'super_admin')`, [password]);
  const adminLogin = await call('login', 'POST', { phone: '999', password: 'password1' });
  const adminCookie = adminLogin.cookie;
  const firstId = (await db.query(`select id from groups where name = 'Renamed First'`)).rows[0].id as number;
  expect((await call('admin-group/name', 'PUT', { groupId: firstId, name: 'Super Renamed' }, adminCookie)).status).toBe(200);
  const adminGroups = await call('admin-groups', 'GET', undefined, adminCookie);
  expect(adminGroups.body.groups.find((g: any) => g.id === firstId).name).toBe('Super Renamed');
  server.close();
});

test("loan guarantor setting preserves requests, removes the savings cap, and limits payouts to group cash", async () => {
  const db = new PGlite();
  await migrate(db);
  const server = createApp(db, 'code', () => '2026-03-10');
  await new Promise<void>(done => server.listen(0, done));
  const url = `http://localhost:${(server.address() as any).port}/api/`;
  const call = async (path: string, data?: object, cookie = '', method = data ? 'POST' : 'GET') => {
    const response = await fetch(url + path, {
      method,
      headers: { ...(data ? { 'content-type': 'application/json' } : {}), cookie },
      body: data && JSON.stringify(data),
    });
    return {
      status: response.status,
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? cookie,
      body: await response.json() as any,
    };
  };
  try {
    await call('setup', {
      code: 'code', group: 'Setting Group', rate: 2, value: 1000, startShares: 1,
      start: '2026-03-01', name: 'Manager', phone: '100', password: 'password1',
    });
    const manager = (await call('login', { phone: '100', password: 'password1' })).cookie;
    for (const [name, phone, role] of [
      ['Borrower', '101', 'member'], ['Treasurer', '102', 'treasurer'],
      ['Guarantor One', '103', 'member'], ['Guarantor Two', '104', 'member'],
    ]) {
      await call('members', { name, phone, role, shares: 1, password: 'password1' }, manager);
    }
    const borrower = (await call('login', { phone: '101', password: 'password1' })).cookie;
    const treasurer = (await call('login', { phone: '102', password: 'password1' })).cookie;

    expect((await call('state', undefined, manager)).body.group.loansNeedGuarantors).toBe(true);
    expect((await call('group/loan-guarantors', { enabled: false }, borrower, 'PUT')).status).toBe(403);
    expect((await call('group/loan-guarantors', { enabled: 'false' }, manager, 'PUT')).status).toBe(400);
    expect((await call('group/loan-guarantors', { enabled: false }, manager, 'PUT')).status).toBe(200);
    expect((await call('state', undefined, manager)).body.group.loansNeedGuarantors).toBe(false);

    expect((await call('limit', { g1: 4, g2: 5 }, borrower)).body.limit).toBeNull();
    expect((await call('loans', { amount: 1500, months: 1 }, borrower)).status).toBe(200);
    expect((await db.query('select over_limit, limit_amount from loans where id = 1')).rows[0])
      .toMatchObject({ over_limit: false, limit_amount: null });
    expect(Number((await db.query('select count(*) c from guarantees where loan_id = 1')).rows[0].c)).toBe(0);
    expect((await call('state', undefined, borrower)).body.group.loansNeedGuarantors).toBe(false);
    const managerState = (await call('state', undefined, manager)).body;
    const reviewInfo = managerState.loans.find((loan: any) => loan.id === 1).reviewContext;
    expect(reviewInfo).toMatchObject({ savings: 1000, unpaidLoans: 0, aboveSavings: 500, availableCash: 4000 });
    expect((await call('state', undefined, treasurer)).body.loans.find((loan: any) => loan.id === 1).reviewContext)
      .toMatchObject({ savings: 1000, aboveSavings: 500, availableCash: 4000 });

    expect((await call('review', { loanId: 1 }, treasurer)).status).toBe(200);
    expect((await call('approve', { loanId: 1 }, manager)).status).toBe(200);
    expect((await call('loans', { amount: 4000, months: 1 }, borrower)).status).toBe(200);
    expect((await call('review', { loanId: 2 }, treasurer)).status).toBe(200);
    const insufficient = await call('approve', { loanId: 2 }, manager);
    expect(insufficient.status).toBe(400);
    expect(insufficient.body.error).toContain('Not enough group cash');
    expect((await db.query('select status from loans where id = 2')).rows[0].status).toBe('reviewed');

    expect((await call('group/loan-guarantors', { enabled: true }, manager, 'PUT')).status).toBe(200);
    expect((await call('state', undefined, manager)).body.group.loansNeedGuarantors).toBe(true);
    expect((await call('loans', { amount: 500, months: 1 }, borrower)).status).toBe(400);
    expect((await call('loans', { amount: 500, months: 1, g1: 4, g2: 5 }, borrower)).status).toBe(200);
    expect(Number((await db.query('select count(*) c from guarantees where loan_id = 3')).rows[0].c)).toBe(2);

    expect((await call('agree', { loanId: 3 }, (await call('login', { phone: '103', password: 'password1' })).cookie)).status).toBe(200);
    expect((await call('agree', { loanId: 3 }, (await call('login', { phone: '104', password: 'password1' })).cookie)).status).toBe(200);
    expect((await call('review', { loanId: 3 }, treasurer)).status).toBe(200);
    expect((await call('approve', { loanId: 3 }, manager)).status).toBe(200);
    expect(Number((await db.query('select count(*) c from pledges where loan_id = 1')).rows[0].c)).toBe(1);
    expect((await call('group/loan-guarantors', { enabled: false }, manager, 'PUT')).status).toBe(200);
    expect(Number((await db.query('select count(*) c from guarantees where loan_id = 3')).rows[0].c)).toBe(2);

    expect((await call('group/loan-guarantors', { enabled: true }, manager, 'PUT')).status).toBe(200);
    expect((await call('loans', { amount: 500, months: 1, g1: 4, g2: 5 }, borrower)).status).toBe(200);
    const guarantor = (await call('login', { phone: '103', password: 'password1' })).cookie;
    expect((await call('decline', { loanId: 4 }, guarantor)).status).toBe(200);
    expect((await db.query('select status from loans where id = 4')).rows[0].status).toBe('pending');
    expect((await call('review', { loanId: 4 }, treasurer)).status).toBe(200);
    expect((await call('approve', { loanId: 4 }, manager)).status).toBe(400);
    expect((await call('reject', { loanId: 4 }, manager)).status).toBe(200);
  } finally {
    server.close();
  }
});

test('staff borrowers use the other staff role for their step and cannot handle their own loans', async () => {
  const db = new PGlite();
  await migrate(db);
  const server = createApp(db, 'code', () => '2026-03-10');
  await new Promise<void>(done => server.listen(0, done));
  const url = `http://localhost:${(server.address() as any).port}/api/`;
  const call = async (path: string, data?: object, cookie = '', method = data ? 'POST' : 'GET') => {
    const response = await fetch(url + path, {
      method,
      headers: { ...(data ? { 'content-type': 'application/json' } : {}), cookie },
      body: data && JSON.stringify(data),
    });
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? cookie, body: await response.json() as any };
  };
  try {
    await call('setup', {
      code: 'code', group: 'Staff Loans', rate: 2, value: 1000, startShares: 1,
      start: '2026-03-01', name: 'Manager', phone: '201', password: 'password1',
    });
    const manager = (await call('login', { phone: '201', password: 'password1' })).cookie;
    await call('members', { name: 'Treasurer', phone: '202', role: 'treasurer', shares: 1, password: 'password1' }, manager);
    const treasurer = (await call('login', { phone: '202', password: 'password1' })).cookie;
    expect((await call('group/loan-guarantors', { enabled: false }, manager, 'PUT')).status).toBe(200);

    expect((await call('loans', { amount: 500, months: 1 }, treasurer)).status).toBe(200);
    expect((await call('review', { loanId: 1 }, treasurer)).status).toBe(403);
    expect((await call('approve', { loanId: 1 }, manager)).status).toBe(403);
    expect((await call('review', { loanId: 1 }, manager)).status).toBe(200);
    expect((await call('approve', { loanId: 1 }, manager)).status).toBe(200);

    expect((await call('loans', { amount: 500, months: 1 }, manager)).status).toBe(200);
    expect((await call('review', { loanId: 2 }, manager)).status).toBe(403);
    expect((await call('review', { loanId: 2 }, treasurer)).status).toBe(200);
    expect((await call('approve', { loanId: 2 }, manager)).status).toBe(403);
    expect((await call('approve', { loanId: 2 }, treasurer)).status).toBe(200);
  } finally {
    server.close();
  }
});

test('simultaneous loan approvals cannot spend the same group cash twice', async () => {
  const db = new PGlite();
  await migrate(db);
  const server = createApp(db, 'code', () => '2026-03-10');
  await new Promise<void>(done => server.listen(0, done));
  const url = `http://localhost:${(server.address() as any).port}/api/`;
  const call = async (path: string, data?: object, cookie = '', method = data ? 'POST' : 'GET') => {
    const response = await fetch(url + path, {
      method,
      headers: { ...(data ? { 'content-type': 'application/json' } : {}), cookie },
      body: data && JSON.stringify(data),
    });
    return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0] ?? cookie };
  };
  try {
    await call('setup', {
      code: 'code', group: 'Cash Group', rate: 2, value: 1000, startShares: 1,
      start: '2026-03-01', name: 'Manager', phone: '301', password: 'password1',
    });
    const manager = (await call('login', { phone: '301', password: 'password1' })).cookie;
    await call('members', { name: 'Treasurer', phone: '302', role: 'treasurer', shares: 1, password: 'password1' }, manager);
    await call('members', { name: 'Borrower One', phone: '303', role: 'member', shares: 1, password: 'password1' }, manager);
    await call('members', { name: 'Borrower Two', phone: '304', role: 'member', shares: 1, password: 'password1' }, manager);
    const treasurer = (await call('login', { phone: '302', password: 'password1' })).cookie;
    const borrowerOne = (await call('login', { phone: '303', password: 'password1' })).cookie;
    const borrowerTwo = (await call('login', { phone: '304', password: 'password1' })).cookie;
    expect((await call('group/loan-guarantors', { enabled: false }, manager, 'PUT')).status).toBe(200);

    expect((await call('loans', { amount: 2000, months: 1 }, borrowerOne)).status).toBe(200);
    expect((await call('loans', { amount: 2000, months: 1 }, borrowerTwo)).status).toBe(200);
    expect((await call('review', { loanId: 1 }, treasurer)).status).toBe(200);
    expect((await call('review', { loanId: 2 }, treasurer)).status).toBe(200);
    const decisions = await Promise.all([
      call('approve', { loanId: 1 }, manager),
      call('approve', { loanId: 2 }, manager),
    ]);
    expect(decisions.map(x => x.status).sort()).toEqual([200, 400]);
    const issued = await db.query("select coalesce(sum(amount), 0) amount from loans where status in ('approved', 'paid')");
    expect(Number(issued.rows[0].amount)).toBe(2000);
  } finally {
    server.close();
  }
});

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
  expect((await call('state', undefined, me)).body.group.pool).toBe(0); // profit is below the cycle charges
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
  expect((await call('savings', { memberId: 1, amount: 10000 }, cash)).status).toBe(200);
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

  // only the manager can correct an expense
  expect((await call('expense', { amount: 500, description: 'Books', date: now }, boss)).status).toBe(200);
  const spent = (await call('state', undefined, boss)).body.expenses[0];
  const fix = { expenseId: spent.id, amount: 700, description: 'Books and pens', date: now };
  expect((await call('editExpense', fix, cash)).status).toBe(403);
  expect((await call('editExpense', { ...fix, expenseId: 999 }, boss)).status).toBe(404);
  expect((await call('editExpense', fix, boss)).status).toBe(200);
  expect((await call('state', undefined, boss)).body.expenses[0]).toMatchObject({ amount: 700, description: 'Books and pens' });

  expect((await call('deleteExpense', { expenseId: spent.id }, cash)).status).toBe(403);
  expect((await call('deleteExpense', { expenseId: spent.id }, boss)).status).toBe(200);
  expect((await call('state', undefined, boss)).body.expenses).toHaveLength(0);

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

test('only the manager can reopen the last closed cycle, and it can be closed again', async () => {
  const db = new PGlite();
  await migrate(db);
  const server = createApp(db, 'code', () => '2027-01-10');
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
  await call('setup', {
    code: 'code', group: 'Reopen Group', rate: 2, value: 1000, startShares: 1,
    start: '2027-01-01', name: 'Manager', phone: '1', password: 'password1',
  });
  const boss = (await call('login', { phone: '1', password: 'password1' })).cookie;
  expect((await call('members', { name: 'Treasurer', phone: '2', shares: 1, password: 'password1', role: 'treasurer' }, boss)).status).toBe(200);
  const cash = (await call('login', { phone: '2', password: 'password1' })).cookie;
  // enough income to cover the cycle charges
  await db.query(`insert into penalty_payments (member_id, amount, paid_on, source) values (1, 20000, '2027-01-10', 'cash')`);

  const closed = await call('cycle/close', {}, boss);
  expect(closed.status).toBe(200);
  const settlementId = closed.body.settlementId;
  expect((await call('state', undefined, boss)).body.cycle.end).toBe('2027-01-10');

  expect((await call('reopenCycle', { settlementId }, cash)).status).toBe(403);
  expect((await call('reopenCycle', { settlementId: 999 }, boss)).status).toBe(409);
  expect((await call('reopenCycle', { settlementId }, boss)).status).toBe(200);

  const state = (await call('state', undefined, boss)).body;
  expect(state.cycle).toMatchObject({ start: '2027-01-01', end: '2027-12-01' });
  expect(state.settlements).toHaveLength(0);
  expect((await call('cycle/close', {}, boss)).status).toBe(200);
  server.close();
});
