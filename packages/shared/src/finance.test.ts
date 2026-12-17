import { describe, expect, it } from 'vitest';
import { allocateRepayment, buildSchedule, formatRwf, splitEvenly } from './index';

describe('money', () => {
  it('formats RWF', () => {
    expect(formatRwf(1234567)).toBe('RWF 1,234,567');
    expect(formatRwf(500)).toBe('RWF 500');
  });
  it('splits evenly with remainder on the last part', () => {
    expect(splitEvenly(100001, 3)).toEqual([33333, 33333, 33335]);
  });
});

describe('flat interest', () => {
  it('100,000 at 2% x 10 months', () => {
    const s = buildSchedule({ principal: 100000, ratePercentPerPeriod: 2, periods: 10, method: 'flat' });
    expect(s.totalInterest).toBe(20000);
    expect(s.totalPayable).toBe(120000);
    expect(s.instalments).toHaveLength(10);
    expect(s.instalments[0].total).toBe(12000);
    expect(s.instalments[9].balanceAfter).toBe(0);
  });
});

describe('reducing-balance interest', () => {
  it('100,000 at 2% x 12 months', () => {
    const s = buildSchedule({ principal: 100000, ratePercentPerPeriod: 2, periods: 12, method: 'reducing' });
    expect(s.instalments[0].interest).toBe(2000);
    expect(s.instalments[0].total).toBe(9456);
    expect(s.instalments.reduce((a, x) => a + x.principal, 0)).toBe(100000);
    expect(s.instalments[11].balanceAfter).toBe(0);
    expect(s.totalInterest).toBeGreaterThan(13400);
    expect(s.totalInterest).toBeLessThan(13500);
    expect(s.totalPayable).toBe(100000 + s.totalInterest);
  });
  it('zero rate splits principal evenly', () => {
    const s = buildSchedule({ principal: 100000, ratePercentPerPeriod: 0, periods: 4, method: 'reducing' });
    expect(s.totalInterest).toBe(0);
    expect(s.instalments.map((x) => x.total)).toEqual([25000, 25000, 25000, 25000]);
  });
  it('rejects bad input', () => {
    expect(() => buildSchedule({ principal: 0, ratePercentPerPeriod: 2, periods: 3, method: 'flat' })).toThrow();
    expect(() => buildSchedule({ principal: 1000, ratePercentPerPeriod: 2, periods: 0, method: 'flat' })).toThrow();
  });
});

describe('repayment allocation', () => {
  it('pays charges, then interest, then principal', () => {
    const a = allocateRepayment(5000, { charges: 500, interest: 2000, principal: 10000 });
    expect(a).toEqual({ charges: 500, interest: 2000, principal: 2500, excess: 0 });
  });
  it('returns excess when payment clears everything', () => {
    const a = allocateRepayment(20000, { charges: 0, interest: 1000, principal: 5000 });
    expect(a).toEqual({ charges: 0, interest: 1000, principal: 5000, excess: 14000 });
  });
  it('partial payment may not even cover interest', () => {
    const a = allocateRepayment(800, { charges: 0, interest: 2000, principal: 10000 });
    expect(a).toEqual({ charges: 0, interest: 800, principal: 0, excess: 0 });
  });
});
