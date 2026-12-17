// All money is stored as whole RWF (integers). Never use floats for stored amounts.
export type Rwf = number;

export function assertRwf(v: number, label = 'amount'): void {
  if (!Number.isSafeInteger(v)) {
    throw new Error(`${label} must be a whole number of RWF`);
  }
}

export function assertPositiveRwf(v: number, label = 'amount'): void {
  assertRwf(v, label);
  if (v <= 0) throw new Error(`${label} must be greater than zero`);
}

export function roundRwf(x: number): Rwf {
  return Math.round(x);
}

export function formatRwf(v: Rwf): string {
  assertRwf(v);
  const sign = v < 0 ? '-' : '';
  const digits = Math.abs(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}RWF ${digits}`;
}

// Splits total into `parts` whole amounts. Any remainder goes to the last part,
// so the parts always add up exactly to total.
export function splitEvenly(total: Rwf, parts: number): Rwf[] {
  assertRwf(total, 'total');
  if (total < 0) throw new Error('total must not be negative');
  if (!Number.isInteger(parts) || parts < 1) throw new Error('parts must be at least 1');
  const base = Math.floor(total / parts);
  const result: Rwf[] = Array(parts).fill(base);
  result[parts - 1] += total - base * parts;
  return result;
}
