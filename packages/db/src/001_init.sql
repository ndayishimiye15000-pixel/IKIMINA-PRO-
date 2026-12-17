create table groups (
  id serial primary key,
  name text not null,
  interest_rate numeric(5,2) not null check (interest_rate >= 0),
  interest_type text not null check (interest_type in ('flat','reducing'))
);
create table members (
  id serial primary key,
  group_id int not null references groups,
  name text not null,
  phone text not null,
  unique (group_id, phone)
);
create table savings (
  id serial primary key,
  member_id int not null references members,
  amount bigint not null check (amount > 0),
  paid_on date not null default current_date,
  voided_at timestamptz,
  void_reason text
);
create table loans (
  id serial primary key,
  member_id int not null references members,
  amount bigint not null check (amount > 0),
  interest_rate numeric(5,2) not null check (interest_rate >= 0),
  interest_type text not null check (interest_type in ('flat','reducing')),
  months int not null check (months > 0),
  status text not null default 'pending'
    check (status in ('pending','approved','rejected','paid'))
);
create table charges (
  id serial primary key,
  loan_id int not null references loans,
  amount bigint not null check (amount > 0),
  reason text not null,
  approved boolean not null default false
);
create table repayments (
  id serial primary key,
  loan_id int not null references loans,
  amount bigint not null check (amount > 0),
  charges bigint not null check (charges >= 0),
  interest bigint not null check (interest >= 0),
  principal bigint not null check (principal >= 0),
  excess bigint not null check (excess >= 0),
  paid_on date not null default current_date,
  voided_at timestamptz,
  void_reason text,
  check (amount = charges + interest + principal + excess)
);
create function no_delete() returns trigger language plpgsql as $$
begin raise exception 'void the record, do not delete'; end $$;
create trigger keep_savings before delete on savings
  for each row execute function no_delete();
create trigger keep_repayments before delete on repayments
  for each row execute function no_delete();
