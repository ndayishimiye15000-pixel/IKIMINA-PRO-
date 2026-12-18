alter table loans add column over_limit boolean not null default false;
alter table loans add column limit_amount bigint;
alter table loans add column limit_reason text;
