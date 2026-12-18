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
