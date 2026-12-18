alter table members add column shares int not null default 0;
update members set shares = (select start_shares from groups g where g.id = members.group_id);
