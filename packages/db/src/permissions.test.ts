import { expect, test } from 'vitest';
import { can } from './permissions';

const member = { role: 'member' as const, groupId: 1, memberId: 5 };
const manager = { role: 'manager' as const, groupId: 1, memberId: 2 };

test('member sees only own records', () => {
  expect(can(member, 'viewRecords', { groupId: 1, memberId: 5 })).toBe(true);
  expect(can(member, 'viewRecords', { groupId: 1, memberId: 6 })).toBe(false);
});

test('staff cannot review or approve their own loans', () => {
  expect(can(manager, 'approveLoan', { groupId: 1, memberId: 2 })).toBe(false);
  expect(can(manager, 'reviewLoan', { groupId: 1, memberId: 2 })).toBe(false);
});

test('the other staff role may substitute for a staff borrower', () => {
  const treasurer = { role: 'treasurer' as const, groupId: 1, memberId: 3 };
  expect(can(manager, 'reviewLoan', { groupId: 1, memberId: 3, memberRole: 'treasurer' })).toBe(true);
  expect(can(treasurer, 'approveLoan', { groupId: 1, memberId: 2, memberRole: 'manager' })).toBe(true);
  expect(can(treasurer, 'approveLoan', { groupId: 1, memberId: 3, memberRole: 'treasurer' })).toBe(false);
});

test('no access to another group', () => {
  expect(can(manager, 'viewRecords', { groupId: 9 })).toBe(false);
});
