import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { can, type Action, type Role } from '../../db/src/permissions';
import { allocateRepayment } from '../../shared/src/allocation';

type User = { id: number; role: Role; groupId: number; memberId: number; name: string };

export async function migrate(db: any) {
  await db.exec('create table if not exists migrations (name text primary key)');
  for (const name of ['001_init.sql', '002_users.sql', '003_loan_flow.sql']) {
    const done = await db.query('select 1 from migrations where name = $1', [name]);
    if (done.rows.length) continue;
    const sql = readFileSync(new URL(`../../db/src/${name}`, import.meta.url), 'utf8');
    await db.transaction(async (tx: any) => {
      await tx.exec(sql);
      await tx.query('insert into migrations (name) values ($1)', [name]);
    });
  }
}

class Bad extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
const need = (ok: unknown, message = 'Not allowed', status = 403) => {
  if (!ok) throw new Bad(message, status);
};
const whole = (v: unknown, max = 1_000_000_000) => {
  const n = Number(v);
  need(Number.isSafeInteger(n) && n > 0 && n <= max, 'Enter a whole number above 0', 400);
  return n;
};
const text = (v: unknown, label: string) => {
  const s = String(v ?? '').trim();
  need(s && s.length <= 100, `Enter ${label}`, 400);
  return s;
};
const hash = (password: unknown) => {
  const p = String(password ?? '');
  need(p.length >= 8, 'Password needs 8 or more characters', 400);
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(p, salt, 32).toString('hex')}`;
};
const matches = (password: unknown, stored: string) => {
  const [salt, key] = stored.split(':');
  return timingSafeEqual(scryptSync(String(password ?? ''), salt, 32), Buffer.from(key, 'hex'));
};

export function createApp(db: any, setupCode: string) {
  const sessions = new Map<string, { id: number; until: number }>();
  const fails = new Map<string, { n: number; until: number }>();
  const all = async (sql: string, p: unknown[] = [], on = db) => (await on.query(sql, p)).rows as any[];
  const one = async (sql: string, p: unknown[] = [], on = db) => (await all(sql, p, on))[0];

  const token = (req: IncomingMessage) => /sid=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
  async function userOf(req: IncomingMessage): Promise<User | undefined> {
    const s = sessions.get(token(req));
    if (!s || s.until < Date.now()) return;
    return one(`select u.id, u.role, u.group_id as "groupId", u.member_id as "memberId", m.name
      from users u join members m on m.id = u.member_id where u.id = $1`, [s.id]);
  }
  const may = (u: User, a: Action, memberId?: number) => can(u, a, { groupId: u.groupId, memberId });

  const person = async (u: User, memberId: unknown, on = db) => {
    const p = await one(`select m.id, u.role from members m join users u on u.member_id = m.id
      where m.id = $1 and m.group_id = $2`, [whole(memberId), u.groupId], on);
    need(p, 'Member not found', 404);
    return p as { id: number; role: Role };
  };
  // Nobody checks or records their own money, except the manager approving.
  const mayRecord = (u: User, p: { id: number; role: Role }) =>
    p.id !== u.memberId && (u.role === 'treasurer' || (u.role === 'manager' && p.role === 'treasurer'));
  const mayReview = (u: User, p: { id: number; role: Role }) =>
    may(u, 'reviewLoan', p.id) && (u.role === 'treasurer' || p.role === 'treasurer');

  const loanOf = async (u: User, id: unknown, on = db) => {
    const l = await one(`select l.* from loans l join members m on m.id = l.member_id
      where l.id = $1 and m.group_id = $2`, [whole(id), u.groupId], on);
    need(l, 'Loan not found', 404);
    return l;
  };

  async function owed(l: any, on = db) {
    const paid = await one(`select coalesce(sum(charges),0) c, coalesce(sum(interest),0) i,
      coalesce(sum(principal),0) p from repayments where loan_id = $1 and voided_at is null`, [l.id], on);
    const extra = await one('select coalesce(sum(amount),0) c from charges where loan_id = $1 and approved', [l.id], on);
    const interest = Math.round(Number(l.amount) * Number(l.interest_rate) * l.months / 100);
    return {
      charges: Number(extra.c) - Number(paid.c),
      interest: interest - Number(paid.i),
      principal: Number(l.amount) - Number(paid.p),
    };
  }

  async function state(u: User) {
    const scope = u.role === 'member' ? 'm.id = $2' : '$2::int > 0';
    const args = [u.groupId, u.memberId];
    const members = await all(`select m.id, m.name, m.phone, u.role,
      coalesce((select sum(amount) from savings s where s.member_id = m.id and s.voided_at is null), 0) savings
      from members m join users u on u.member_id = m.id
      where m.group_id = $1 and ${scope} order by m.name`, args);
    const loans = await all(`select l.*, m.name, u.role from loans l join members m on m.id = l.member_id
      join users u on u.member_id = m.id where m.group_id = $1 and ${scope} order by l.id desc`, args);
    for (const l of loans) {
      const p = { id: l.member_id, role: l.role as Role };
      const o = await owed(l);
      l.amount = Number(l.amount);
      l.left = ['approved', 'paid'].includes(l.status) ? o.charges + o.interest + o.principal : null;
      l.charges = await all('select id, amount, reason, approved from charges where loan_id = $1 order by id', [l.id]);
      l.actions = [];
      if (l.status === 'pending' && mayReview(u, p)) l.actions.push('review', 'reject');
      if (l.status === 'reviewed' && may(u, 'approveLoan', p.id)) l.actions.push('approve', 'reject');
      if (l.status === 'approved' && mayRecord(u, p)) l.actions.push('repay', 'charge');
      if (may(u, 'approveCharge', p.id)) l.actions.push('approveCharge');
    }
    return {
      user: u,
      members: members.map(m => ({ ...m, savings: Number(m.savings), record: mayRecord(u, { id: m.id, role: m.role }) })),
      loans,
    };
  }

  async function addPerson(on: any, groupId: number, b: any, role: Role) {
    const phone = text(b.phone, 'a phone number');
    const m = await one('insert into members (group_id, name, phone) values ($1, $2, $3) returning id',
      [groupId, text(b.name, 'a name'), phone], on);
    await on.query('insert into users (group_id, member_id, phone, password_hash, role) values ($1,$2,$3,$4,$5)',
      [groupId, m.id, phone, hash(b.password), role]);
  }

  const posts: Record<string, (u: User, b: any) => Promise<unknown>> = {
    async members(u, b) {
      need(may(u, 'addMember'));
      need(['member', 'treasurer'].includes(b.role), 'Pick a role', 400);
      await db.transaction((tx: any) => addPerson(tx, u.groupId, b, b.role));
    },
    async password(u, b) {
      const row = await one('select password_hash h from users where id = $1', [u.id]);
      need(matches(b.old, row.h), 'Old password is wrong', 400);
      await db.query('update users set password_hash = $1 where id = $2', [hash(b.password), u.id]);
    },
    async savings(u, b) {
      need(mayRecord(u, await person(u, b.memberId)));
      await db.query('insert into savings (member_id, amount) values ($1, $2)', [whole(b.memberId), whole(b.amount)]);
    },
    async loans(u, b) {
      need(may(u, 'requestLoan', u.memberId));
      const g = await one('select interest_rate r from groups where id = $1', [u.groupId]);
      await db.query(`insert into loans (member_id, amount, interest_rate, interest_type, months)
        values ($1, $2, $3, 'flat', $4)`, [u.memberId, whole(b.amount), g.r, whole(b.months, 60)]);
    },
    async review(u, b) {
      const l = await loanOf(u, b.loanId);
      need(l.status === 'pending' && mayReview(u, await person(u, l.member_id)));
      await db.query(`update loans set status = 'reviewed', reviewed_by = $1 where id = $2`, [u.id, l.id]);
    },
    async approve(u, b) {
      const l = await loanOf(u, b.loanId);
      need(l.status === 'reviewed' && may(u, 'approveLoan', l.member_id));
      await db.query(`update loans set status = 'approved', approved_by = $1 where id = $2`, [u.id, l.id]);
    },
    async reject(u, b) {
      const l = await loanOf(u, b.loanId);
      const p = await person(u, l.member_id);
      need((l.status === 'pending' && mayReview(u, p)) || (l.status === 'reviewed' && may(u, 'approveLoan', p.id)));
      await db.query(`update loans set status = 'rejected' where id = $1`, [l.id]);
    },
    async charge(u, b) {
      const l = await loanOf(u, b.loanId);
      need(l.status === 'approved' && mayRecord(u, await person(u, l.member_id)));
      await db.query('insert into charges (loan_id, amount, reason) values ($1, $2, $3)',
        [l.id, whole(b.amount), text(b.reason, 'a reason')]);
    },
    async approveCharge(u, b) {
      const c = await one('select * from charges where id = $1', [whole(b.chargeId)]);
      need(c, 'Charge not found', 404);
      const l = await loanOf(u, c.loan_id);
      need(l.status === 'approved' && may(u, 'approveCharge', l.member_id));
      await db.query('update charges set approved = true where id = $1', [c.id]);
    },
    async repay(u, b) {
      await db.transaction(async (tx: any) => {
        const l = await loanOf(u, b.loanId, tx);
        need(l.status === 'approved' && mayRecord(u, await person(u, l.member_id, tx)));
        const o = await owed(l, tx);
        const total = o.charges + o.interest + o.principal;
        const amount = whole(b.amount);
        need(amount <= total, `Too much. Left to pay: RWF ${total}`, 400);
        const a = allocateRepayment(amount, o);
        await tx.query(`insert into repayments (loan_id, amount, charges, interest, principal, excess)
          values ($1,$2,$3,$4,$5,$6)`, [l.id, amount, a.charges, a.interest, a.principal, a.excess]);
        if (amount === total) await tx.query(`update loans set status = 'paid' where id = $1`, [l.id]);
      });
    },
  };

  async function body(req: IncomingMessage) {
    need(req.headers['content-type'] === 'application/json', 'Bad request', 400);
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      need(raw.length < 10_000, 'Too big', 413);
    }
    try { return JSON.parse(raw || '{}') ?? {}; } catch { throw new Bad('Bad request'); }
  }

  return createServer(async (req, res) => {
    const send = (status: number, data: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
      res.end(JSON.stringify(data));
    };
    const signIn = (id: number) => {
      const sid = randomBytes(24).toString('hex');
      sessions.set(sid, { id, until: Date.now() + 8 * 3600_000 });
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      send(200, {}, { 'set-cookie': `sid=${sid}; HttpOnly; SameSite=Strict; Path=/${secure}` });
    };
    try {
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(readFileSync(new URL('./index.html', import.meta.url)));
      }
      const path = (req.url ?? '').replace('/api/', '');
      if (req.method === 'GET' && path === 'state') {
        const u = await userOf(req);
        if (u) return send(200, await state(u));
        return send(200, { needsSetup: !(await one('select 1 from users limit 1')) });
      }
      need(req.method === 'POST', 'Not found', 404);
      const b = await body(req);
      if (path === 'setup') {
        need(b.code === setupCode, 'Wrong setup code');
        const rate = Number(b.rate);
        need(rate >= 0 && rate <= 100, 'Enter a rate from 0 to 100', 400);
        await db.transaction(async (tx: any) => {
          need(!(await one('select 1 from users limit 1', [], tx)), 'Already set up');
          const g = await one(`insert into groups (name, interest_rate, interest_type)
            values ($1, $2, 'flat') returning id`, [text(b.group, 'a group name'), rate], tx);
          await addPerson(tx, g.id, b, 'manager');
        });
        return send(200, {});
      }
      if (path === 'login') {
        const phone = String(b.phone ?? '').trim();
        const f = fails.get(phone);
        need(!f || f.n < 5 || f.until < Date.now(), 'Too many tries. Wait 15 minutes.', 429);
        const row = await one('select id, password_hash h from users where phone = $1', [phone]);
        if (!row || !matches(b.password, row.h)) {
          fails.set(phone, { n: f && f.until > Date.now() ? f.n + 1 : 1, until: Date.now() + 900_000 });
          throw new Bad('Wrong phone or password', 401);
        }
        fails.delete(phone);
        return signIn(row.id);
      }
      if (path === 'logout') {
        sessions.delete(token(req));
        return send(200, {});
      }
      const u = await userOf(req);
      need(u, 'Please log in', 401);
      need(Object.hasOwn(posts, path), 'Not found', 404);
      await posts[path](u!, b);
      send(200, {});
    } catch (e: any) {
      if (e instanceof Bad) return send(e.status, { error: e.message });
      if (e?.code === '23505') return send(400, { error: 'Phone already used' });
      console.error(e);
      send(500, { error: 'Something failed' });
    }
  });
}
