import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { createApp, migrate } from './app';

// pg returns bigint columns as text; the app expects numbers
pg.types.setTypeParser(20, (v: string) => Number(v));

function connect(): any {
  const url = process.env.DATABASE_URL;
  if (!url) return new PGlite(fileURLToPath(new URL('../data', import.meta.url)));
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  const wrap = (c: any) => ({
    query: (sql: string, params?: unknown[]) => c.query(sql, params),
    exec: (sql: string) => c.query(sql),
  });
  return {
    ...wrap(pool),
    async transaction(fn: (tx: any) => Promise<any>) {
      const c = await pool.connect();
      try {
        await c.query('begin');
        const out = await fn(wrap(c));
        await c.query('commit');
        return out;
      } catch (e) {
        await c.query('rollback');
        throw e;
      } finally {
        c.release();
      }
    },
  };
}

const db = connect();
await migrate(db);
const setupCode = process.env.SETUP_CODE || randomBytes(4).toString('hex');
const { rows } = await db.query('select 1 from users limit 1');
const port = Number(process.env.PORT) || 3000;
createApp(db, setupCode).listen(port, () => {
  console.log('Open port', port);
  if (!rows.length) console.log('SETUP CODE:', setupCode);
});
