/**
 * Lock part of the savings of the borrower and the 2 guarantors for a loan.
 * Each person locks the same share of their free savings, so a guarantor with
 * more free savings carries more. Shares add up to the loan amount, or to all
 * free savings when the manager approved a loan above them.
 */
export function lockShares(amount: number, free: number[]): number[] {
  const total = free.reduce((a, b) => a + b, 0);
  if (total <= 0) return free.map(() => 0);
  if (amount >= total) return [...free]; // over the limit: lock all free savings
  const shares = free.map(f => Number((BigInt(amount) * BigInt(f)) / BigInt(total)));
  let rest = amount - shares.reduce((a, b) => a + b, 0);
  for (let i = 0; rest > 0 && i < 1000; i++) {
    const k = i % free.length;
    if (shares[k] < free[k]) { shares[k]++; rest--; }
  }
  return shares;
}

/** Split an unpaid amount between 2 guarantors by what each locked. Never above what they locked. */
export function splitCharge(unpaid: number, locked1: number, locked2: number): [number, number] {
  if (unpaid <= 0 || locked1 + locked2 <= 0) return [0, 0];
  let t1 = Math.min(locked1, Math.round((unpaid * locked1) / (locked1 + locked2)));
  const t2 = Math.min(locked2, unpaid - t1);
  t1 = Math.min(locked1, unpaid - t2);
  return [t1, t2];
}
