alter table groups add column cycle_start date not null default current_date;
alter table loans add column start_date date;
update loans set start_date = current_date where status in ('approved', 'paid') and start_date is null;
update groups set interest_type = 'reducing';
