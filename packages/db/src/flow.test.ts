import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';

test('loan goes pending, reviewed, approved', async () => {
  const db = new PGlite();
  for (const f of ['001_init.sql', '002_users.sql', '003_loan_flow.sql', '015_loan_review_process.sql']) {
    await db.exec(readFileSync(new URL(f, import.meta.url), 'utf8'));
  }
  await db.exec(`
    insert into groups (name, interest_rate, interest_type) values ('A', 2, 'flat');
    insert into members (group_id, name, phone) values (1, 'Test', '0780000000');
    insert into users (group_id, phone, password_hash, role)
      values (1, '1', 'x', 'treasurer'), (1, '2', 'x', 'manager');
    insert into loans (member_id, amount, interest_rate, interest_type, months)
      values (1, 100000, 2, 'flat', 10);
  `);
  await expect(db.exec("update loans set status = 'rejected'")).rejects.toThrow();
  await expect(db.exec("update loans set status = 'approved', approved_by = 2")).rejects.toThrow();
  await db.exec("update loans set status = 'reviewed', reviewed_by = 1");
  await expect(db.exec('update loans set amount = 1')).rejects.toThrow();
  await db.exec("update loans set status = 'approved', approved_by = 2");
});
