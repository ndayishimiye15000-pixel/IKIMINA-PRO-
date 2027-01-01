alter table savings add column paid_shares numeric(20, 6) not null default 0
  check (paid_shares >= 0);
update savings s set paid_shares = round(s.amount::numeric / g.share_value, 6)
  from members m join groups g on g.id = m.group_id
  where m.id = s.member_id and g.share_value > 0;
alter table penalty_payments add column source text not null default 'cash'
  check (source in ('cash', 'settlement'));
alter table repayments drop constraint repayments_source_check;
alter table repayments add constraint repayments_source_check
  check (source in ('cash', 'savings', 'settlement'));

create table expenses (
  id serial primary key,
  group_id int not null references groups,
  amount bigint not null check (amount > 0),
  description text not null,
  spent_on date not null,
  recorded_by int references users
);
create trigger keep_expenses before delete on expenses
  for each row execute function no_delete();

create table cycle_settlements (
  id serial primary key,
  group_id int not null references groups,
  cycle_start date not null,
  cycle_end date not null,
  closed_at timestamptz not null default now(),
  closed_by int not null references users,
  cash_available bigint not null check (cash_available >= 0),
  total_savings bigint not null check (total_savings >= 0),
  total_profit bigint not null,
  total_profit_charges bigint not null default 0 check (total_profit_charges >= 0),
  system_subscription_charge bigint not null default 0 check (system_subscription_charge >= 0),
  manager_reward_charge bigint not null default 0 check (manager_reward_charge >= 0),
  treasurer_reward_charge bigint not null default 0 check (treasurer_reward_charge >= 0),
  total_deductions bigint not null check (total_deductions >= 0),
  total_payout bigint not null check (total_payout >= 0),
  cash_difference bigint not null,
  rounding_difference bigint not null,
  cash_shortfall bigint not null check (cash_shortfall >= 0),
  unallocated_profit bigint not null,
  unique (group_id, cycle_start, cycle_end),
  check (total_profit_charges = system_subscription_charge + manager_reward_charge + treasurer_reward_charge)
);
create table cycle_settlement_payouts (
  id serial primary key,
  settlement_id int not null references cycle_settlements,
  member_id int not null references members,
  paid_shares numeric(20, 6) not null check (paid_shares >= 0),
  savings bigint not null check (savings >= 0),
  profit bigint not null,
  profit_charge bigint not null default 0 check (profit_charge >= 0),
  role_reward bigint not null default 0 check (role_reward >= 0),
  deductions bigint not null check (deductions >= 0),
  loan_deduction bigint not null check (loan_deduction >= 0),
  penalty_deduction bigint not null check (penalty_deduction >= 0),
  amount bigint not null check (amount >= 0),
  remaining_debt bigint not null check (remaining_debt >= 0),
  cash_reduction bigint not null check (cash_reduction >= 0),
  unique (settlement_id, member_id)
);
create trigger keep_cycle_settlements before delete on cycle_settlements
  for each row execute function no_delete();
create trigger keep_cycle_settlement_payouts before delete on cycle_settlement_payouts
  for each row execute function no_delete();
