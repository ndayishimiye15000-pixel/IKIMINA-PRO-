alter table groups add column cycle_end date;
update groups set cycle_end = (cycle_start + interval '11 months')::date;
alter table groups alter column cycle_end set not null;
alter table groups add constraint groups_cycle_dates_order check (cycle_end > cycle_start);
