import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { createApp, migrate } from './app';

const db = new PGlite(fileURLToPath(new URL('../data', import.meta.url)));
await migrate(db);
const setupCode = randomBytes(4).toString('hex');
const { rows } = await db.query('select 1 from users limit 1');
createApp(db, setupCode).listen(3000, () => {
  console.log('Open port 3000');
  if (!rows.length) console.log('SETUP CODE:', setupCode);
});
