export type Role = 'manager' | 'treasurer' | 'member' | 'super_admin';
export type Action = 'addMember' | 'requestLoan' | 'reviewLoan' | 'approveLoan'
  | 'approveCharge' | 'recordSaving' | 'recordRepayment' | 'viewRecords';

const allowed: Record<Role, Action[]> = {
  manager: ['addMember', 'requestLoan', 'reviewLoan', 'approveLoan', 'approveCharge', 'viewRecords'],
  treasurer: ['requestLoan', 'reviewLoan', 'approveLoan', 'recordSaving', 'recordRepayment', 'viewRecords'],
  member: ['requestLoan', 'viewRecords'],
  super_admin: [],
};

export function can(
  user: { role: Role; groupId: number; memberId?: number },
  action: Action,
  target: { groupId: number; memberId?: number; memberRole?: Role },
): boolean {
  if (user.groupId !== target.groupId) return false;
  if (!allowed[user.role].includes(action)) return false;
  const own = user.memberId !== undefined && user.memberId === target.memberId;
  if (action === 'requestLoan') return own;
  if (action === 'reviewLoan') {
    return !own && (user.role === 'treasurer' && target.memberRole !== 'treasurer'
      || user.role === 'manager' && target.memberRole === 'treasurer');
  }
  if (action === 'approveLoan') {
    return !own && (user.role === 'manager' && target.memberRole !== 'manager'
      || user.role === 'treasurer' && target.memberRole === 'manager');
  }
  if (user.role === 'member') return own;
  return true;
}
