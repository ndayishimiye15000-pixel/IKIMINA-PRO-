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
