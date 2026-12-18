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
