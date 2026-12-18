create table share_changes (
  id serial primary key,
  member_id int not null references members,
  shares int not null check (shares > 0),
  from_month text not null
);
