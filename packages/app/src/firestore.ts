import type { Firestore } from 'firebase-admin/firestore';

type Row = Record<string, unknown>;
type QueryResult = { rows: Row[] };
type SqlExecutor = {
  query(sql: string, params?: unknown[]): Promise<QueryResult>;
  exec(sql: string): Promise<unknown>;
};
type SqlConnection = SqlExecutor & {
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
};
type Snapshot = Map<string, Row>;

const TABLES = [
  'groups',
  'members',
  'users',
  'savings',
  'loans',
  'charges',
  'repayments',
  'guarantees',
  'pledges',
  'deductions',
  'penalty_payments',
  'share_buys',
  'share_changes',
  'expenses',
  'cycle_settlements',
  'cycle_settlement_payouts',
] as const;

const FIELDS: Record<(typeof TABLES)[number], string[]> = {
  groups: ['id', 'name', 'interest_rate', 'interest_type', 'cycle_start', 'cycle_end', 'share_value', 'start_shares', 'loans_need_guarantors'],
  members: ['id', 'group_id', 'name', 'phone', 'joined_on', 'shares'],
  users: ['id', 'group_id', 'member_id', 'phone', 'password_hash', 'role'],
  savings: ['id', 'member_id', 'amount', 'paid_shares', 'paid_on', 'voided_at', 'void_reason'],
  loans: [
    'id', 'member_id', 'amount', 'interest_rate', 'interest_type', 'months', 'status',
    'reviewed_by', 'approved_by', 'start_date', 'over_limit', 'limit_amount', 'limit_reason',
  ],
  charges: ['id', 'loan_id', 'amount', 'reason', 'approved'],
  repayments: [
    'id', 'loan_id', 'amount', 'charges', 'interest', 'principal', 'excess',
    'paid_on', 'voided_at', 'void_reason', 'source',
  ],
  guarantees: ['loan_id', 'member_id', 'status', 'decided_on'],
  pledges: ['loan_id', 'member_id', 'role', 'amount'],
  deductions: ['id', 'loan_id', 'member_id', 'amount', 'taken_on'],
  penalty_payments: ['id', 'member_id', 'amount', 'paid_on', 'source'],
  share_buys: ['id', 'member_id', 'shares', 'bought_on'],
  share_changes: ['id', 'member_id', 'shares', 'from_month'],
  expenses: ['id', 'group_id', 'amount', 'description', 'spent_on', 'recorded_by'],
  cycle_settlements: [
    'id', 'group_id', 'cycle_start', 'cycle_end', 'closed_at', 'closed_by', 'cash_available',
    'total_savings', 'total_profit', 'total_profit_charges', 'system_subscription_charge',
    'manager_reward_charge', 'treasurer_reward_charge', 'total_deductions', 'total_payout',
    'cash_difference', 'rounding_difference', 'cash_shortfall', 'unallocated_profit',
  ],
  cycle_settlement_payouts: [
    'id', 'settlement_id', 'member_id', 'paid_shares', 'savings', 'profit', 'profit_charge', 'role_reward',
    'deductions', 'loan_deduction', 'penalty_deduction', 'amount', 'remaining_debt', 'cash_reduction',
  ],
};

const SEQUENCED_TABLES = [
  'groups', 'members', 'users', 'savings', 'loans', 'charges', 'repayments',
  'deductions', 'penalty_payments', 'share_buys', 'share_changes', 'expenses',
  'cycle_settlements', 'cycle_settlement_payouts',
] as const;

const COMPOSITE_KEYS: Partial<Record<(typeof TABLES)[number], string[]>> = {
  guarantees: ['loan_id', 'member_id'],
  pledges: ['loan_id', 'member_id'],
};

const dateFields = new Set([
  'cycle_start', 'cycle_end', 'joined_on', 'paid_on', 'start_date', 'taken_on', 'decided_on', 'bought_on',
  'spent_on',
]);
const metadataRef = 'system/storage';
const maxTransactionChanges = 400;

function rowValue(value: unknown, field: string): unknown {
  if (!(value instanceof Date)) return value;
  return dateFields.has(field) ? value.toISOString().slice(0, 10) : value.toISOString();
}

function normalizeRow(table: (typeof TABLES)[number], row: Row): Row {
  const normalized = Object.fromEntries(FIELDS[table].map(field => [field, rowValue(row[field] ?? null, field)]));
  if (table === 'groups' && normalized.loans_need_guarantors == null) normalized.loans_need_guarantors = true;
  if (table === 'cycle_settlements') {
    for (const field of [
      'total_profit_charges', 'system_subscription_charge', 'manager_reward_charge', 'treasurer_reward_charge',
    ]) {
      if (normalized[field] == null) normalized[field] = 0;
    }
  }
  if (table === 'cycle_settlement_payouts') {
    for (const field of ['profit_charge', 'role_reward']) {
      if (normalized[field] == null) normalized[field] = 0;
    }
  }
  if (table === 'groups' && !normalized.cycle_end && typeof normalized.cycle_start === 'string') {
    const [year, month, day] = normalized.cycle_start.split('-').map(Number);
    normalized.cycle_end = new Date(Date.UTC(year, month + 10, day)).toISOString().slice(0, 10);
  }
  return normalized;
}

function docId(table: (typeof TABLES)[number], row: Row): string {
  const keys = COMPOSITE_KEYS[table] ?? ['id'];
  return keys.map(key => String(row[key])).join('_');
}

function snapshotKey(table: (typeof TABLES)[number], row: Row): string {
  return `${table}/${docId(table, row)}`;
}

function stable(value: Row): string {
  return JSON.stringify(Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])));
}

async function takeSnapshot(db: Pick<SqlExecutor, 'query'>): Promise<Snapshot> {
  const snapshot: Snapshot = new Map();
  for (const table of TABLES) {
    const { rows } = await db.query(`select * from ${table}`);
    for (const row of rows) {
      const normalized = normalizeRow(table, row);
      snapshot.set(snapshotKey(table, normalized), normalized);
    }
  }
  return snapshot;
}

async function firestoreSnapshot(firestore: Firestore): Promise<Snapshot> {
  const snapshot: Snapshot = new Map();
  for (const table of TABLES) {
    const collection = await firestore.collection(table).get();
    for (const doc of collection.docs) {
      const row = normalizeRow(table, doc.data());
      snapshot.set(`${table}/${doc.id}`, row);
    }
  }
  return snapshot;
}

function rowsFor(snapshot: Snapshot, table: (typeof TABLES)[number]): Row[] {
  return [...snapshot.entries()]
    .filter(([key]) => key.startsWith(`${table}/`))
    .map(([, row]) => row);
}

async function writeSnapshot(firestore: Firestore, snapshot: Snapshot): Promise<void> {
  const entries = [...snapshot.entries()];
  for (let offset = 0; offset < entries.length; offset += 400) {
    const batch = firestore.batch();
    for (const [key, row] of entries.slice(offset, offset + 400)) {
      const [table, id] = key.split('/');
      batch.set(firestore.collection(table).doc(id), row);
    }
    await batch.commit();
  }
}

async function insertSnapshot(db: SqlConnection, snapshot: Snapshot): Promise<void> {
  await db.transaction(async tx => {
    for (const table of TABLES) {
      for (const row of rowsFor(snapshot, table)) {
        const fields = FIELDS[table];
        await tx.query(
          `insert into ${table} (${fields.join(', ')}) values (${fields.map((_, i) => `$${i + 1}`).join(', ')})`,
          fields.map(field => row[field] ?? null),
        );
      }
    }
    for (const table of SEQUENCED_TABLES) {
      const { rows } = await tx.query(`select coalesce(max(id), 0) as id from ${table}`);
      const max = Number(rows[0]?.id ?? 0);
      await tx.query(`select setval($1::regclass, $2, $3)`, [`${table}_id_seq`, max || 1, max > 0]);
    }
  });
}

export async function initializeFirestoreStorage(
  firestore: Firestore,
  engine: SqlConnection,
  openLegacy: () => Promise<{ db: SqlConnection; close: () => Promise<void> }>,
): Promise<SqlConnection> {
  const metadata = firestore.doc(metadataRef);
  const marker = await metadata.get();
  let version = Number(marker.get('version') ?? 0);
  let cloud = await firestoreSnapshot(firestore);

  if (marker.get('state') !== 'initialized') {
    const importing = marker.get('state') === 'importing';
    const hasCloudRows = cloud.size > 0;
    if (!importing && hasCloudRows) {
      throw new Error('Firestore has application data but no completed storage marker; refusing to overwrite it.');
    }

    await firestore.runTransaction(async tx => {
      const current = await tx.get(metadata);
      if (!current.exists) tx.create(metadata, { state: 'importing', version: 0 });
      else if (current.get('state') !== 'importing' && current.get('state') !== 'initialized') {
        throw new Error('Firestore storage metadata has an invalid state.');
      }
    });

    if (marker.get('state') !== 'initialized') {
      const legacy = await openLegacy();
      let old: Snapshot;
      try {
        old = await takeSnapshot(legacy.db);
      } finally {
        await legacy.close();
      }
      if (importing && hasCloudRows && old.size === 0) {
        throw new Error('A Firestore import was interrupted; the original SQL database is required to resume it.');
      }
      if (!importing || old.size > 0) await writeSnapshot(firestore, old);
      await firestore.runTransaction(async tx => {
        const current = await tx.get(metadata);
        tx.set(metadata, { state: 'initialized', version: Number(current.get('version') ?? 0) });
      });
    }

    cloud = await firestoreSnapshot(firestore);
    version = Number((await metadata.get()).get('version') ?? 0);
  }

  await insertSnapshot(engine, cloud);
  return new FirestoreSqlMirror(engine, firestore, cloud, version);
}

class FirestoreSqlMirror implements SqlConnection {
  constructor(
    private readonly engine: SqlConnection,
    private readonly firestore: Firestore,
    private snapshot: Snapshot,
    private version: number,
  ) {}

  private async persist(next: Snapshot): Promise<void> {
    const changes: { key: string; row?: Row }[] = [];
    for (const [key, row] of next) {
      const previous = this.snapshot.get(key);
      if (!previous || stable(previous) !== stable(row)) changes.push({ key, row });
    }
    for (const key of this.snapshot.keys()) {
      if (!next.has(key)) changes.push({ key });
    }
    if (!changes.length) return;
    if (changes.length > maxTransactionChanges) {
      throw new Error(`Firestore write exceeds the ${maxTransactionChanges}-record transaction limit.`);
    }

    const metadata = this.firestore.doc(metadataRef);
    await this.firestore.runTransaction(async tx => {
      const state = await tx.get(metadata);
      const actualVersion = Number(state.get('version') ?? 0);
      if (state.get('state') !== 'initialized' || actualVersion !== this.version) {
        throw new Error('Firestore data changed in another process. Restart this server to reload it.');
      }

      const refs = changes.map(({ key }) => {
        const [table, id] = key.split('/');
        return this.firestore.collection(table).doc(id);
      });
      await Promise.all(refs.map(ref => tx.get(ref)));

      changes.forEach(({ row }, index) => {
        if (row) tx.set(refs[index], row);
        else tx.delete(refs[index]);
      });
      tx.set(metadata, { state: 'initialized', version: actualVersion + 1 });
    });
    this.snapshot = next;
    this.version += 1;
  }

  async query(sql: string, params?: unknown[]): Promise<QueryResult> {
    if (/^\s*(select|with)\b/i.test(sql)) return this.engine.query(sql, params);
    return this.engine.transaction(async tx => {
      const result = await tx.query(sql, params);
      await this.persist(await takeSnapshot(tx));
      return result;
    });
  }

  async exec(sql: string): Promise<unknown> {
    return this.engine.transaction(async tx => {
      const result = await tx.exec(sql);
      await this.persist(await takeSnapshot(tx));
      return result;
    });
  }

  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return this.engine.transaction(async tx => {
      const result = await fn(tx);
      await this.persist(await takeSnapshot(tx));
      return result;
    });
  }
}
