export type Role = 'manager' | 'treasurer' | 'member';
export type Action = 'addMember' | 'requestLoan' | 'reviewLoan' | 'approveLoan'
  | 'approveCharge' | 'recordSaving' | 'recordRepayment' | 'viewRecords';

const allowed: Record<Role, Action[]> = {
  manager: ['addMember', 'requestLoan', 'approveLoan', 'approveCharge', 'viewRecords'],
  treasurer: ['requestLoan', 'reviewLoan', 'recordSaving', 'recordRepayment', 'viewRecords'],
  member: ['requestLoan', 'viewRecords'],
};

export function can(
  user: { role: Role; groupId: number; memberId?: number },
  action: Action,
  target: { groupId: number; memberId?: number },
): boolean {
  if (user.groupId !== target.groupId) return false;
  if (!allowed[user.role].includes(action)) return false;
  const own = user.memberId !== undefined && user.memberId === target.memberId;
  if (action === 'requestLoan' || user.role === 'member') return own;
  if (['reviewLoan', 'approveLoan', 'approveCharge'].includes(action)) return !own;
  return true;
}
