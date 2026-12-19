alter table groups add column status text not null default 'active'
  check (status in ('active', 'suspended'));
alter table groups add column subscription_expires_at date;

alter table users alter column group_id drop not null;
alter table users drop constraint users_role_check;
alter table users add constraint users_role_check
  check (role in ('manager', 'treasurer', 'member', 'super_admin'));
alter table users drop constraint users_check;
alter table users add constraint users_tenant_check check (
  (role = 'super_admin' and group_id is null and member_id is null)
  or (role <> 'super_admin' and group_id is not null and (role <> 'member' or member_id is not null))
);
