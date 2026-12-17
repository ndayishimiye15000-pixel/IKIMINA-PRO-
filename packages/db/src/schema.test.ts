import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, expect, test } from 'vitest';

const db = new PGlite();

beforeAll(async () => {
  await db.exec(readFileSync(new URL('./001_init.sql', import.meta.url), 'utf8'));
  await db.exec(`
    insert into groups (name, interest_rate, interest_type) values ('A', 2, 'flat');
    insert into members (group_id, name, phone) values (1, 'Test', '0780000000');
    insert into savings (member_id, amount) values (1, 5000);
    insert into loans (member_id, amount, interest_rate, interest_type, months)
      values (1, 100000, 2, 'flat', 10);
  `);
});

test('rejects negative savings', async () => {
  await expect(db.exec('insert into savings (member_id, amount) values (1, -1)')).rejects.toThrow();
});

test('rejects a wrong repayment split', async () => {
  await expect(db.exec(`insert into repayments (loan_id, amount, charges, interest, principal, excess)
    values (1, 1000, 0, 0, 500, 0)`)).rejects.toThrow();
});

test('blocks delete', async () => {
  await expect(db.exec('delete from savings')).rejects.toThrow();
});
