-- 0053: what a thread of the app's chat reads of its project (ADR 0128 slice 4b, D-602). Never edit an
-- earlier migration; add a new one instead. A privileged change for Didi's review.
--
-- The app's role still reads no decision and no evidence. It gets two views that show only plans: the
-- accepted ones, and those Didi sent back with their words. A view reads with its owner's rights.

-- The newest summary of each project's code. The runner writes it when Triage reads the repo map.
create table factory.project_summaries (
  project_id uuid primary key references factory.projects (id),
  commit_sha text not null check (commit_sha ~ '^[0-9a-f]{40}$'),
  summary text not null,
  at timestamptz not null
);
alter table factory.project_summaries enable row level security;
create policy runner_all on factory.project_summaries for all to factory_runner
  using (true) with check (true);
create policy app_read on factory.project_summaries for select to factory_app using (true);
grant select, insert, update on factory.project_summaries to factory_runner;
grant select on factory.project_summaries to factory_app;

create view factory.app_accepted_plans as
select d.id, d.project_id, n.title, d.text_verbatim as plan,
       e.payload ->> 'productDirection' as product_direction,
       case when d.scope ->> 'acceptedBy' = 'council' then 'council' else 'didi' end as accepted_by,
       d.recorded_at as at
from factory.decisions d
join factory.nodes n on n.id = d.node_id
left join factory.evidence e
  on e.node_id = d.node_id and e.kind = 'agent_report' and e.recorded_by = 'planning'
     and e.id::text = d.scope ->> 'submissionId'
where d.kind = 'council_decision' and d.scope ->> 'kind' = 'plan_accepted'
  and d.scope ->> 'recordedBy' = 'runner'
  and not exists (select from factory.decision_events v where v.decision_id = d.id);

create view factory.app_returned_plans as
select d.id, d.project_id, n.title, d.text_verbatim as words, d.recorded_at as at
from factory.gate_requests g
join factory.decisions d on d.id = g.decision_id
join factory.nodes n on n.id = g.node_id
where g.topic_key = 'plan-approval:' || g.node_id and g.status = 'answered'
  and d.kind = 'answer' and d.by_actor = 'didi'
  and not exists (select from factory.decision_events v where v.decision_id = d.id);

grant select on factory.app_accepted_plans, factory.app_returned_plans to factory_app;
