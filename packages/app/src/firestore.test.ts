import { PGlite } from '@electric-sql/pglite';
import type { Firestore } from 'firebase-admin/firestore';
import { expect, test } from 'vitest';
import { initializeFirestoreStorage } from './firestore';
import { migrate } from './app';

type Data = Record<string, unknown>;
type Ref = { path: string; get(): Promise<{ exists: boolean; get(field: string): unknown; data(): Data | undefined }> };

class MemoryFirestore {
  private readonly documents = new Map<string, Data>();

  doc(path: string): Ref {
    return {
      path,
      get: async () => {
        const data = this.documents.get(path);
        return {
          exists: data !== undefined,
          get: (field: string) => data?.[field],
          data: () => data,
        };
      },
    };
  }

  collection(name: string) {
    return {
      doc: (id: string) => this.doc(`${name}/${id}`),
      get: async () => ({
        docs: [...this.documents.entries()]
          .filter(([path]) => path.startsWith(`${name}/`))
          .map(([path, data]) => ({ id: path.slice(name.length + 1), data: () => data })),
      }),
    };
  }

  batch() {
    const writes: [Ref, Data][] = [];
    return {
      set: (ref: Ref, data: Data) => { writes.push([ref, data]); return this; },
      commit: async () => { for (const [ref, data] of writes) this.documents.set(ref.path, data); },
    };
  }

  async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    const writes: [string, Ref, Data?][] = [];
    const tx = {
      get: async (ref: Ref) => {
        const data = this.documents.get(ref.path);
        return {
          exists: data !== undefined,
          get: (field: string) => data?.[field],
          data: () => data,
        };
      },
      create: (ref: Ref, data: Data) => { writes.push(['set', ref, data]); return tx; },
      set: (ref: Ref, data: Data) => { writes.push(['set', ref, data]); return tx; },
      delete: (ref: Ref) => { writes.push(['delete', ref]); return tx; },
    };
    const result = await fn(tx);
    for (const [operation, ref, data] of writes) {
      if (operation === 'delete') this.documents.delete(ref.path);
      else this.documents.set(ref.path, data!);
    }
    return result;
  }

  read(path: string): Data | undefined {
    return this.documents.get(path);
  }
}

test('imports existing SQL rows and persists later transactions to Firestore', async () => {
  const legacy = new PGlite();
  await migrate(legacy);
  await legacy.query(
    `insert into groups (name, interest_rate, interest_type, cycle_start, cycle_end, share_value, start_shares)
     values ('Savings group', 2, 'reducing', '2026-03-01', '2027-02-01', 1000, 1)`,
  );

  const engine = new PGlite();
  await migrate(engine);
  const store = new MemoryFirestore();
  const db = await initializeFirestoreStorage(store as unknown as Firestore, engine, async () => ({
    db: legacy,
    close: async () => {},
  }));

  expect((await db.query('select name from groups')).rows[0].name).toBe('Savings group');
  expect((await db.query('select loans_need_guarantors from groups where id = 1')).rows[0].loans_need_guarantors).toBe(true);
  expect(store.read('groups/1')?.name).toBe('Savings group');
  expect(store.read('groups/1')?.cycle_end).toBe('2027-02-01');
  expect(store.read('groups/1')?.loans_need_guarantors).toBe(true);

  const inserted = await db.query(
    `insert into groups (name, interest_rate, interest_type, cycle_start, cycle_end, share_value, start_shares)
     values ('Second group', 1, 'reducing', '2026-03-01', '2027-02-01', 500, 2) returning id`,
  );
  expect(inserted.rows[0].id).toBe(2);
  expect(store.read('groups/2')?.name).toBe('Second group');

  await db.transaction(async tx => {
    await tx.query('update groups set loans_need_guarantors = $1 where id = $2', [false, 1]);
    await tx.query('update groups set share_value = $1 where id = $2', [1200, 1]);
    await tx.query('update groups set share_value = $1 where id = $2', [700, 2]);
  });
  expect(store.read('groups/1')?.loans_need_guarantors).toBe(false);
  expect(store.read('groups/1')?.share_value).toBe(1200);
  expect(store.read('groups/2')?.share_value).toBe(700);

  await db.query(`insert into expenses (group_id, amount, description, spent_on)
    values (1, 150, 'Room rental', '2026-04-01')`);
  const member = await db.query(`insert into members (group_id, name, phone, joined_on, shares)
    values (1, 'Manager', '1', '2026-03-01', 1) returning id`);
  await db.query(`insert into users (group_id, member_id, phone, password_hash, role)
    values (1, $1, '1', 'hash', 'manager')`, [member.rows[0].id]);
  const closed = await db.query(`insert into cycle_settlements
    (group_id, cycle_start, cycle_end, closed_by, cash_available, total_savings, total_profit,
      total_profit_charges, system_subscription_charge, manager_reward_charge, treasurer_reward_charge,
      total_deductions, total_payout, cash_difference, rounding_difference, cash_shortfall, unallocated_profit)
    values (1, '2026-03-01', '2027-02-01', 1, 6000, 900, 15100, 15000, 5000, 5000, 5000, 0, 6000, 0, 0, 0, 0)
    returning id`);
  await db.query(`insert into cycle_settlement_payouts
    (settlement_id, member_id, paid_shares, savings, profit, profit_charge, role_reward, deductions,
      loan_deduction, penalty_deduction, amount, remaining_debt, cash_reduction)
    values ($1, $2, 1, 900, 15100, 15000, 5000, 0, 0, 0, 6000, 0, 0)`, [closed.rows[0].id, member.rows[0].id]);
  expect(store.read('expenses/1')?.description).toBe('Room rental');
  expect(store.read('cycle_settlements/1')?.total_profit_charges).toBe(15000);
  expect(store.read('cycle_settlements/1')?.system_subscription_charge).toBe(5000);
  expect(store.read('cycle_settlements/1')?.total_payout).toBe(6000);
  expect(store.read('cycle_settlement_payouts/1')?.profit_charge).toBe(15000);
  expect(store.read('cycle_settlement_payouts/1')?.role_reward).toBe(5000);
  expect(store.read('cycle_settlement_payouts/1')?.amount).toBe(6000);

  const restarted = new PGlite();
  await migrate(restarted);
  const restored = await initializeFirestoreStorage(store as unknown as Firestore, restarted, legacy);
  expect((await restored.query('select count(*) as count from groups')).rows[0].count).toBe(2);
  expect((await restored.query('select loans_need_guarantors from groups where id = 1')).rows[0].loans_need_guarantors).toBe(false);
  expect((await restored.query('select description from expenses where id = 1')).rows[0].description).toBe('Room rental');
  expect((await restored.query('select total_profit_charges from cycle_settlements where id = 1')).rows[0].total_profit_charges).toBe(15000);
  expect((await restored.query('select treasurer_reward_charge from cycle_settlements where id = 1')).rows[0].treasurer_reward_charge).toBe(5000);
  expect((await restored.query('select total_payout from cycle_settlements where id = 1')).rows[0].total_payout).toBe(6000);
  expect((await restored.query('select role_reward from cycle_settlement_payouts where id = 1')).rows[0].role_reward).toBe(5000);

  await legacy.close();
  await engine.close();
  await restarted.close();
}, 20_000);
