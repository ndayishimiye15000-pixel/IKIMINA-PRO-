create table if not exists audit_logs (
  id serial primary key,
  user_id integer,
  action text not null,
  record_type text not null,
  record_id integer,
  old_values text,
  new_values text,
  created_at timestamptz not null default now()
);
