import { assertPositiveRwf, roundRwf, splitEvenly, type Rwf } from './money';

export type InterestMethod = 'flat' | 'reducing';

export interface ScheduleInput {
  principal: Rwf;
  ratePercentPerPeriod: number; // e.g. 2 means 2% per period (usually per month)
  periods: number; // number of instalments
  method: InterestMethod;
}

export interface Instalment {
  number: number;
  principal: Rwf;
  interest: Rwf;
  total: Rwf;
  balanceAfter: Rwf; // outstanding principal after this instalment
}

export interface Schedule {
  instalments: Instalment[];
  totalInterest: Rwf;
  totalPayable: Rwf;
}

function validate(i: ScheduleInput): void {
  assertPositiveRwf(i.principal, 'principal');
  if (!Number.isInteger(i.periods) || i.periods < 1) {
    throw new Error('periods must be a whole number of at least 1');
  }
  if (!Number.isFinite(i.ratePercentPerPeriod) || i.ratePercentPerPeriod < 0) {
    throw new Error('rate must be zero or more');
  }
}

function flatSchedule(i: ScheduleInput): Schedule {
  const totalInterest = roundRwf((i.principal * i.ratePercentPerPeriod * i.periods) / 100);
  const principals = splitEvenly(i.principal, i.periods);
  const interests = splitEvenly(totalInterest, i.periods);
  let balance = i.principal;
  const instalments: Instalment[] = principals.map((p, idx) => {
    balance -= p;
    const interest = interests[idx];
    return { number: idx + 1, principal: p, interest, total: p + interest, balanceAfter: balance };
  });
  return { instalments, totalInterest, totalPayable: i.principal + totalInterest };
}

function reducingSchedule(i: ScheduleInput): Schedule {
  const r = i.ratePercentPerPeriod / 100;
  const n = i.periods;
  const pmt =
    r === 0 ? roundRwf(i.principal / n) : roundRwf((i.principal * r) / (1 - Math.pow(1 + r, -n)));
  let balance = i.principal;
  let totalInterest = 0;
  const instalments: Instalment[] = [];
  for (let k = 1; k <= n; k++) {
    const interest = roundRwf(balance * r);
    let principal = k === n ? balance : Math.min(pmt - interest, balance);
    if (principal < 0) principal = 0;
    balance -= principal;
    totalInterest += interest;
    instalments.push({
      number: k,
      principal,
      interest,
      total: principal + interest,
      balanceAfter: balance,
    });
  }
  return { instalments, totalInterest, totalPayable: i.principal + totalInterest };
}

export function buildSchedule(input: ScheduleInput): Schedule {
  validate(input);
  return input.method === 'flat' ? flatSchedule(input) : reducingSchedule(input);
}
