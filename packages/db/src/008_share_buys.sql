create table share_buys (
  id serial primary key,
  member_id int not null references members,
  shares int not null check (shares > 0),
  bought_on date not null
);
