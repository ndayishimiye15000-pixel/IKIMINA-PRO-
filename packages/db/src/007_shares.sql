alter table groups add column share_value bigint not null default 0;
alter table groups add column start_shares int not null default 0;
alter table members add column joined_on date;
create table penalty_payments (
  id serial primary key,
  member_id int not null references members,
  amount bigint not null check (amount > 0),
  paid_on date not null
);
