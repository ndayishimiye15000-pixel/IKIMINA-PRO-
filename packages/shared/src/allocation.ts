import { assertRwf, assertPositiveRwf, type Rwf } from './money';

export interface Owed {
  charges: Rwf;
  interest: Rwf;
  principal: Rwf;
}

export interface Allocation extends Owed {
  excess: Rwf; // amount left after everything owed is cleared
}

// Order: approved charges first, then interest, then principal.
export function allocateRepayment(payment: Rwf, owed: Owed): Allocation {
  assertPositiveRwf(payment, 'payment');
  assertRwf(owed.charges, 'charges');
  assertRwf(owed.interest, 'interest');
  assertRwf(owed.principal, 'principal');
  if (owed.charges < 0 || owed.interest < 0 || owed.principal < 0) {
    throw new Error('owed amounts must not be negative');
  }
  let left = payment;
  const charges = Math.min(left, owed.charges);
  left -= charges;
  const interest = Math.min(left, owed.interest);
  left -= interest;
  const principal = Math.min(left, owed.principal);
  left -= principal;
  return { charges, interest, principal, excess: left };
}
