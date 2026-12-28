-- 0055: Didi's answers to open requests from Foreman's app (ADR 0131, D-610). Never edit an earlier
-- migration; add a new one instead. A privileged change for Didi's review.
--
-- One table that the app's role adds to and never changes. The runner reads an answer, checks it
-- again and records it as Didi's decision, so the role still gets no right on Foreman's own records.

create table factory.app_answers (
  -- One answer for each request. A request that is asked again is a new one.
  gate_request_id uuid primary key references factory.gate_requests (id),
  choice text not null check (choice in ('approve', 'changes_requested', 'reject')),
  options text[] not null,
  words text not null check (length(words) <= 8000),
  at timestamptz not null
);

create trigger append_only_row before update or delete on factory.app_answers
  for each row execute function factory.forbid_change();
create trigger append_only_truncate before truncate on factory.app_answers
  for each statement execute function factory.forbid_change();
alter table factory.app_answers enable row level security;
create policy runner_read on factory.app_answers for select to factory_runner using (true);
create policy app_all on factory.app_answers for all to factory_app using (true) with check (true);
grant select on factory.app_answers to factory_runner;
grant select, insert on factory.app_answers to factory_app;
