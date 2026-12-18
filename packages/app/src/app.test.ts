import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';
import { createApp, migrate } from './app';

test('member asks, treasurer reviews, manager approves, loan is paid', async () => {
  const db = new PGlite();
  await migrate(db);
  const server = createApp(db, 'code');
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
  await call('setup', { code: 'code', group: 'A', rate: 2, name: 'Manager', phone: '1', password });
  const login = async (phone: string) => (await call('login', { phone, password })).cookie;
  const boss = await login('1');
  await call('members', { name: 'Treasurer', phone: '2', password, role: 'treasurer' }, boss);
  await call('members', { name: 'Member', phone: '3', password, role: 'member' }, boss);
  const cash = await login('2');
  const me = await login('3');

  await call('loans', { amount: 100000, months: 10 }, me);
  expect((await call('approve', { loanId: 1 }, boss)).status).toBe(403);
  expect((await call('review', { loanId: 1 }, boss)).status).toBe(403);
  expect((await call('review', { loanId: 1 }, cash)).status).toBe(200);
  expect((await call('approve', { loanId: 1 }, boss)).status).toBe(200);
  expect((await call('repay', { loanId: 1, amount: 1000 }, me)).status).toBe(403);
  expect((await call('repay', { loanId: 1, amount: 120001 }, cash)).status).toBe(400);
  expect((await call('repay', { loanId: 1, amount: 120000 }, cash)).status).toBe(200);
  const state = (await call('state', undefined, me)).body;
  expect(state.loans[0].status).toBe('paid');
  expect(state.members).toHaveLength(1);
  server.close();
}, 30_000);
