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
