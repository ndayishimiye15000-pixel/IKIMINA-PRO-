import { expect, test } from 'vitest';
import { allocateRepayment } from './allocation';
import { addMonths, contributionDeadline, cycleInfo, statement } from './loan';

test('loan months shrink through the cycle', () => {
  expect(cycleInfo('2026-01-15', '2026-01-20').maxMonths).toBe(11);
  expect(cycleInfo('2026-01-15', '2026-02-01').maxMonths).toBe(10);
  expect(cycleInfo('2026-01-15', '2026-11-05').maxMonths).toBe(1);
  expect(cycleInfo('2026-01-15', '2026-12-31').maxMonths).toBe(0);
  expect(cycleInfo('2026-01-15', '2027-01-02').maxMonths).toBe(11);
  expect(cycleInfo('2026-01-15', '2027-01-02').nextStart).toBe('2028-01-01');
  expect(cycleInfo('2026-03-01', '2026-02-01').maxMonths).toBe(0);
});

test('cycle length follows inclusive calendar months', () => {
  expect(cycleInfo('2027-01-01', '2027-01-15', '2027-12-31')).toMatchObject({ months: 12, month: 1, maxMonths: 11 });
  expect(cycleInfo('2027-01-01', '2027-11-15', '2027-12-31')).toMatchObject({ months: 12, month: 11, maxMonths: 1 });
  expect(cycleInfo('2027-01-01', '2027-12-15', '2027-12-31')).toMatchObject({ months: 12, month: 12, maxMonths: 0 });
  expect(cycleInfo('2027-01-01', '2027-05-15', '2027-06-30')).toMatchObject({ months: 6, month: 5, maxMonths: 1 });
  expect(cycleInfo('2027-01-01', '2027-07-15', '2027-06-30')).toMatchObject({ months: 6, month: 1, maxMonths: 5 });
});

test('adding months cuts to month end', () => {
  expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
  expect(addMonths('2026-11-15', 3)).toBe('2027-02-15');
});

const loan = { amount: 5000, rate: 5, months: 6, startDate: '2026-01-10' };

test('interest is charged up front and due on the month day', () => {
  expect(statement(loan, 0, [], '2026-01-10').total).toBe(5250);
  const due = statement(loan, 0, [], '2026-02-10');
  expect(due.capitalized).toBe(0);
  expect(due.interest).toBe(250);
});

test('unpaid interest is added and earns interest', () => {
  const a = statement(loan, 0, [], '2026-02-11');
  expect(a.capitalized).toBe(250);
  expect(a.interest).toBe(263);
  expect(a.total).toBe(5513);
  const b = statement(loan, 0, [], '2026-03-11');
  expect(b.capitalized).toBe(513);
  expect(b.interest).toBe(276);
});

test('paying the month interest in time stops compounding', () => {
  const pay = [{ date: '2026-02-05', charges: 0, interest: 250, principal: 0 }];
  const s = statement(loan, 0, pay, '2026-02-11');
  expect(s.capitalized).toBe(0);
  expect(s.interest).toBe(250);
  expect(s.principal).toBe(5000);
});

test('allocation and statement agree', () => {
  const s = statement(loan, 0, [], '2026-02-11');
  const a = allocateRepayment(s.total, { charges: s.charges, interest: s.interest + s.capitalized, principal: s.principal });
  expect(a.interest).toBe(513);
  expect(a.principal).toBe(5000);
  expect(a.excess).toBe(0);
});

test('monthly saving is due by the 30th', () => {
  expect(contributionDeadline('2026-03-10')).toBe('2026-03-30');
  expect(contributionDeadline('2026-02-10')).toBe('2026-02-28');
});

test('cycle start of the running cycle', () => {
  expect(cycleInfo('2026-01-15', '2026-05-01').thisStart).toBe('2026-01-01');
  expect(cycleInfo('2026-01-15', '2027-02-01').thisStart).toBe('2027-01-01');
});
