import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import pg from 'pg';
import { initializeFirestoreStorage } from './firestore';
import { createApp, migrate } from './app';

// pg returns bigint columns as text; the app expects numbers
pg.types.setTypeParser(20, (v: string) => Number(v));

function connectSql(): any {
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

async function closeSql(db: any) {
  if (typeof db.close === 'function') await db.close();
  else if (typeof db.end === 'function') await db.end();
}

async function connectFirestore(): Promise<any> {
  const projectId = process.env.FIREBASE_PROJECT_ID
    || process.env.GOOGLE_CLOUD_PROJECT
    || process.env.GCLOUD_PROJECT;
  if (!projectId) throw new Error('Set FIREBASE_PROJECT_ID to use Firestore storage.');

  const app = getApps().some(item => item.name === 'ikimina')
    ? getApp('ikimina')
    : initializeApp({ projectId }, 'ikimina');
  const firestore = getFirestore(app);
  const engine = new PGlite();
  await migrate(engine);

  try {
    return await initializeFirestoreStorage(firestore, engine, async () => {
      const dataDir = fileURLToPath(new URL('../data', import.meta.url));
      if (!process.env.DATABASE_URL && !existsSync(dataDir)) {
        return {
          db: { query: async () => ({ rows: [] }) } as any,
          close: async () => {},
        };
      }
      const db = connectSql();
      await migrate(db);
      return { db, close: () => closeSql(db) };
    });
  } catch (error) {
    await closeSql(engine);
    throw error;
  }
}

const backend = process.env.STORAGE_BACKEND ?? 'firestore';
if (backend !== 'firestore' && backend !== 'sql') {
  throw new Error(`Unsupported STORAGE_BACKEND: ${backend}`);
}
const db = backend === 'firestore' ? await connectFirestore() : connectSql();
if (backend === 'sql') await migrate(db);
const setupCode = process.env.SETUP_CODE || randomBytes(4).toString('hex');
const { rows } = await db.query('select 1 from users limit 1');
const port = Number(process.env.PORT) || 3000;
createApp(db, setupCode).listen(port, () => {
  console.log('Open port', port);
  console.log('Storage backend:', backend);
  if (!rows.length) console.log('SETUP CODE:', setupCode);
});
