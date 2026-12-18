#!/usr/bin/env bash
set -e
[ -f packages/shared/src/allocation.ts ] || { echo "Run this in the IKIMINA-PRO- folder"; exit 1; }
mkdir -p packages/app/src packages/db/src
cat > packages/db/src/002_users.sql <<'IKI_EOF'
alter table members add unique (id, group_id);
create table users (
  id serial primary key,
  group_id int not null references groups,
  member_id int unique,
  phone text not null unique,
  password_hash text not null,
  role text not null check (role in ('manager','treasurer','member')),
  foreign key (member_id, group_id) references members (id, group_id),
  check (role <> 'member' or member_id is not null)
);
IKI_EOF
cat > packages/db/src/003_loan_flow.sql <<'IKI_EOF'
alter table loans drop constraint loans_status_check;
alter table loans add constraint loans_status_check
  check (status in ('pending','reviewed','approved','rejected','paid'));
alter table loans add column reviewed_by int references users;
alter table loans add column approved_by int references users;

create function loan_flow() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'pending' then raise exception 'new loan must be pending'; end if;
    return new;
  end if;
  if new.status <> old.status and (old.status, new.status) not in
    (('pending','reviewed'), ('pending','rejected'), ('reviewed','approved'),
     ('reviewed','rejected'), ('approved','paid'))
  then raise exception 'wrong loan step'; end if;
  if old.status <> 'pending' and
    (new.member_id, new.amount, new.interest_rate, new.interest_type, new.months)
    is distinct from
    (old.member_id, old.amount, old.interest_rate, old.interest_type, old.months)
  then raise exception 'loan is locked after review'; end if;
  if new.status = 'reviewed' and new.reviewed_by is null
  then raise exception 'reviewer needed'; end if;
  if new.status = 'approved' and new.approved_by is null
  then raise exception 'approver needed'; end if;
  return new;
end $$;
create trigger loan_steps before insert or update on loans
  for each row execute function loan_flow();
IKI_EOF
cat > packages/db/src/permissions.ts <<'IKI_EOF'
export type Role = 'manager' | 'treasurer' | 'member';
export type Action = 'addMember' | 'requestLoan' | 'reviewLoan' | 'approveLoan'
  | 'approveCharge' | 'recordSaving' | 'recordRepayment' | 'viewRecords';

const allowed: Record<Role, Action[]> = {
  manager: ['addMember', 'requestLoan', 'reviewLoan', 'approveLoan', 'approveCharge', 'viewRecords'],
  treasurer: ['requestLoan', 'reviewLoan', 'recordSaving', 'recordRepayment', 'viewRecords'],
  member: ['requestLoan', 'viewRecords'],
};

export function can(
  user: { role: Role; groupId: number; memberId?: number },
  action: Action,
  target: { groupId: number; memberId?: number },
): boolean {
  if (user.groupId !== target.groupId) return false;
  if (!allowed[user.role].includes(action)) return false;
  const own = user.memberId !== undefined && user.memberId === target.memberId;
  if (action === 'requestLoan' || user.role === 'member') return own;
  if (action === 'reviewLoan') return !own;
  return true;
}
IKI_EOF
cat > packages/db/src/permissions.test.ts <<'IKI_EOF'
import { expect, test } from 'vitest';
import { can } from './permissions';

const member = { role: 'member' as const, groupId: 1, memberId: 5 };
const manager = { role: 'manager' as const, groupId: 1, memberId: 2 };

test('member sees only own records', () => {
  expect(can(member, 'viewRecords', { groupId: 1, memberId: 5 })).toBe(true);
  expect(can(member, 'viewRecords', { groupId: 1, memberId: 6 })).toBe(false);
});

test('manager may approve own loan but not review it', () => {
  expect(can(manager, 'approveLoan', { groupId: 1, memberId: 2 })).toBe(true);
  expect(can(manager, 'reviewLoan', { groupId: 1, memberId: 2 })).toBe(false);
});

test('no access to another group', () => {
  expect(can(manager, 'viewRecords', { groupId: 9 })).toBe(false);
});
IKI_EOF
cat > packages/app/package.json <<'IKI_EOF'
{
  "name": "@ikimina/app",
  "private": true,
  "type": "module",
  "scripts": { "start": "vite-node src/main.ts", "test": "vitest run" },
  "dependencies": { "@electric-sql/pglite": "^0.2.0", "vite-node": "^2.1.9" },
  "devDependencies": { "vitest": "^2.1.9" }
}
IKI_EOF
cat > packages/app/src/main.ts <<'IKI_EOF'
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
IKI_EOF
cat > packages/app/src/app.ts <<'IKI_EOF'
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
IKI_EOF
cat > packages/app/src/index.html <<'IKI_EOF'
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ikimina Pro</title>
<style>
:root { --bg:#f3f7f4; --card:#fff; --ink:#14261d; --soft:#51665a; --line:#c9d8ce; --main:#12613f; --on:#fff; color-scheme:light }
@media (prefers-color-scheme: dark) { :root { --bg:#0f1a14; --card:#17261d; --ink:#e8f2ec; --soft:#a3b9ac; --line:#2e4638; --main:#6fd0a0; --on:#0f1a14; color-scheme:dark } }
body { margin:0 auto; max-width:34rem; padding:1rem; background:var(--bg); color:var(--ink); font:16px/1.5 system-ui, sans-serif }
h1 { color:var(--main); margin:.2rem 0 1rem } h2 { font-size:1.1rem; margin:1.6rem 0 .5rem }
.box { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:.8rem; margin:.5rem 0 }
.sum { font-size:1.6rem; font-weight:700 } .soft { color:var(--soft) }
input, select, button { font:inherit; box-sizing:border-box; padding:.6rem; border-radius:6px; border:1px solid var(--line); background:var(--card); color:var(--ink) }
input, select { width:100%; margin:.25rem 0 }
button { background:var(--main); color:var(--on); border:0; margin:.25rem .4rem .25rem 0 }
#msg { color:var(--main); font-weight:700; min-height:1.5rem }
</style>
<h1>Ikimina Pro</h1>
<p id="msg" role="status"></p>
<main id="app"></main>
<script>
const app = document.querySelector('#app'), msg = document.querySelector('#msg');
const rwf = n => 'RWF ' + Number(n).toLocaleString('en');
function el(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(Boolean));
  return e;
}
async function post(path, data) {
  msg.textContent = '';
  const r = await fetch('/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const out = await r.json();
  if (!r.ok) { msg.textContent = out.error; return false; }
  await load();
  msg.textContent = 'Done';
  return true;
}
function form(path, fields, label, extra = {}) {
  const inputs = fields.map(([name, hint, type = 'text']) =>
    el('input', { name, placeholder: hint, type, required: true, ariaLabel: hint }));
  return el('form', { onsubmit: e => {
    e.preventDefault();
    post(path, { ...extra, ...Object.fromEntries(new FormData(e.target)) });
  } }, ...inputs, el('button', {}, label));
}
function loanBox(l) {
  const has = a => l.actions.includes(a);
  return el('div', { className: 'box' },
    el('b', {}, l.name + ': ' + rwf(l.amount)),
    el('div', { className: 'soft' }, `${l.months} months, ${Number(l.interest_rate)}% a month, ${l.status}`),
    l.left !== null && el('div', {}, 'Left to pay: ' + rwf(l.left)),
    ...l.charges.map(c => el('div', {}, `Charge ${rwf(c.amount)}: ${c.reason} (${c.approved ? 'approved' : 'waiting'}) `,
      !c.approved && l.status === 'approved' && has('approveCharge') &&
        el('button', { onclick: () => post('approveCharge', { chargeId: c.id }) }, 'Approve charge'))),
    ...['review', 'approve', 'reject'].filter(has).map(a =>
      el('button', { onclick: () => confirm(a + ' this loan?') && post(a, { loanId: l.id }) }, a[0].toUpperCase() + a.slice(1))),
    has('repay') && form('repay', [['amount', 'Amount paid', 'number']], 'Save payment', { loanId: l.id }),
    has('charge') && form('charge', [['amount', 'Charge amount', 'number'], ['reason', 'Reason']], 'Add charge', { loanId: l.id }));
}
async function load() {
  const s = await (await fetch('/api/state')).json();
  if (s.needsSetup) return app.replaceChildren(el('h2', {}, 'Set up your group'),
    form('setup', [['code', 'Setup code from terminal'], ['group', 'Group name'], ['rate', 'Interest % a month', 'number'],
      ['name', 'Manager name'], ['phone', 'Manager phone', 'tel'], ['password', 'Password (8+)', 'password']], 'Create group'));
  if (!s.user) return app.replaceChildren(el('h2', {}, 'Log in'),
    form('login', [['phone', 'Phone', 'tel'], ['password', 'Password', 'password']], 'Log in'));
  const u = s.user;
  const parts = [
    el('p', {}, `${u.name} (${u.role}) `, el('button', { onclick: () => post('logout', {}) }, 'Log out')),
    el('h2', {}, u.role === 'member' ? 'My savings' : 'Members'),
    ...s.members.map(m => el('div', { className: 'box' }, el('div', {}, `${m.name}, ${m.phone}`),
      el('div', { className: 'sum' }, rwf(m.savings)),
      m.record && form('savings', [['amount', 'Amount saved', 'number']], 'Save money', { memberId: m.id }))),
    el('h2', {}, 'Ask for a loan'),
    form('loans', [['amount', 'Amount', 'number'], ['months', 'Months', 'number']], 'Send request'),
    el('h2', {}, 'Loans'),
    ...(s.loans.length ? s.loans.map(loanBox) : [el('p', { className: 'soft' }, 'No loans yet.')]),
  ];
  if (u.role === 'manager') {
    const f = form('members', [['name', 'Name'], ['phone', 'Phone', 'tel'], ['password', 'First password (8+)', 'password']], 'Add person');
    f.prepend(el('select', { name: 'role', ariaLabel: 'Role' }, el('option', {}, 'member'), el('option', {}, 'treasurer')));
    parts.push(el('h2', {}, 'Add a person'), f);
  }
  parts.push(el('h2', {}, 'Change password'),
    form('password', [['old', 'Old password', 'password'], ['password', 'New password (8+)', 'password']], 'Change password'));
  app.replaceChildren(...parts);
}
load();
</script>
</html>
IKI_EOF
cat > packages/app/src/app.test.ts <<'IKI_EOF'
import { PGlite } from '@electric-sql/pglite';
import { expect, test } from 'vitest';
import { createApp, migrate } from './app';

test('member asks, treasurer reviews, manager approves, loan is paid', async () => {
  const db = new PGlite();
  await migrate(db);
  const server = createApp(db, 'code');
  await new Promise<void>(done => server.listen(0, done));
  const url = `http://localhost:${(server.address() as any).port}/api/`;
  const call = async (path: string, data?: object, cookie = '') => {
    const r = await fetch(url + path, {
      method: data ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', cookie },
      body: data && JSON.stringify(data),
    });
    return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '', body: await r.json() as any };
  };
  const password = 'password1';
  await call('setup', { code: 'code', group: 'A', rate: 2, name: 'Manager', phone: '1', password });
  const login = async (phone: string) => (await call('login', { phone, password })).cookie;
  const boss = await login('1');
  await call('members', { name: 'Treasurer', phone: '2', password, role: 'treasurer' }, boss);
  await call('members', { name: 'Member', phone: '3', password, role: 'member' }, boss);
  const cash = await login('2');
  const me = await login('3');

  await call('loans', { amount: 100000, months: 10 }, me);
  expect((await call('approve', { loanId: 1 }, boss)).status).toBe(403);
  expect((await call('review', { loanId: 1 }, boss)).status).toBe(403);
  expect((await call('review', { loanId: 1 }, cash)).status).toBe(200);
  expect((await call('approve', { loanId: 1 }, boss)).status).toBe(200);
  expect((await call('repay', { loanId: 1, amount: 1000 }, me)).status).toBe(403);
  expect((await call('repay', { loanId: 1, amount: 120001 }, cash)).status).toBe(400);
  expect((await call('repay', { loanId: 1, amount: 120000 }, cash)).status).toBe(200);
  const state = (await call('state', undefined, me)).body;
  expect(state.loans[0].status).toBe('paid');
  expect(state.members).toHaveLength(1);
  server.close();
}, 30_000);
IKI_EOF
grep -qx 'packages/app/data' .gitignore || echo 'packages/app/data' >> .gitignore
pnpm install && pnpm test
echo "Tests done. Start the app with: pnpm --filter @ikimina/app start"
