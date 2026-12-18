create table guarantees (
  loan_id int not null references loans,
  member_id int not null references members,
  status text not null default 'asked' check (status in ('asked','agreed','declined')),
  decided_on date,
  primary key (loan_id, member_id)
);
create table pledges (
  loan_id int not null references loans,
  member_id int not null references members,
  role text not null check (role in ('borrower','guarantor')),
  amount bigint not null check (amount >= 0),
  primary key (loan_id, member_id)
);
create table deductions (
  id serial primary key,
  loan_id int not null references loans,
  member_id int not null references members,
  amount bigint not null check (amount > 0),
  taken_on date not null
);
alter table repayments add column source text not null default 'cash'
  check (source in ('cash','savings'));
