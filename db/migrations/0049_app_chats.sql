-- 0049: the chats of Foreman's app (ADR 0128, D-593). Never edit an earlier migration; add a new one
-- instead. A privileged change for Didi's review.
--
-- Four tables of the app's own role. It adds rows and changes none, so what Didi said and which plan
-- was shown stay as they were. It gets no new right on Foreman's own records.

-- The main chat, and one row for each thread. A thread's id is also its piece of work's id in the app.
create table factory.chats (
  id text primary key,
  project_id uuid references factory.projects (id),
  title text not null check (length(title) between 1 and 300),
  created_at timestamptz not null,
  check ((id = 'main') = (project_id is null)),
  check (id = 'main' or id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
);
create index chats_newest on factory.chats (created_at desc);
insert into factory.chats (id, title, created_at) values ('main', 'Foreman', now());

-- What happened in a conversation, in order (src/core/chat.ts, ChatEntry). `body` holds the entry
-- without its kind.
create table factory.chat_messages (
  id uuid primary key,
  chat_id text not null references factory.chats (id),
  seq bigint generated always as identity unique,
  kind text not null check (kind in ('didi', 'retry', 'persona', 'asked', 'failed')),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  at timestamptz not null
);
create index chat_messages_in_order on factory.chat_messages (chat_id, seq);

-- Each version of a thread's plan card, whole.
create table factory.chat_plans (
  chat_id text not null references factory.chats (id) check (chat_id <> 'main'),
  version integer not null check (version > 0),
  content jsonb not null check (jsonb_typeof(content) = 'object'),
  -- SHA-256 of the content, which "Build it" names.
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  at timestamptz not null,
  primary key (chat_id, version)
);

-- One row for each turn that reached a model. No text.
create table factory.chat_calls (
  id uuid primary key,
  chat_id text not null references factory.chats (id),
  persona text not null check (persona in ('product', 'developer', 'designer', 'quality')),
  provider text not null,
  model text not null,
  tier text not null check (tier in ('standard', 'flex', 'priority')),
  -- Two when the first answer could not be used.
  requests integer not null check (requests >= 0),
  tokens jsonb not null,
  cost_usd numeric not null check (cost_usd >= 0),
  at timestamptz not null
);
create index chat_calls_of_chat on factory.chat_calls (chat_id);
create index chat_calls_newest on factory.chat_calls (at desc);

do $$
declare
  name text;
begin
  foreach name in array array['chats', 'chat_messages', 'chat_plans', 'chat_calls'] loop
    execute format('create trigger append_only_row before update or delete on factory.%I
      for each row execute function factory.forbid_change()', name);
    execute format('create trigger append_only_truncate before truncate on factory.%I
      for each statement execute function factory.forbid_change()', name);
    execute format('alter table factory.%I enable row level security', name);
    execute format('create policy runner_read on factory.%I for select to factory_runner using (true)', name);
    execute format('create policy app_all on factory.%I for all to factory_app
      using (true) with check (true)', name);
    execute format('grant select on factory.%I to factory_runner', name);
    execute format('grant select, insert on factory.%I to factory_app', name);
  end loop;
end $$;

-- The chat picks its model from the routing settings (ADR 0114), which hold no secret.
alter policy app_read on factory.settings
  using (key in ('kill_switch', 'dry_run', 'stall_phone_alert_after_minutes', 'failure_threshold',
                 'daily_spend_call_usd', 'trusted_docs_hosts', 'package_registries', 'model_catalog',
                 'model_routing_policy', 'model_providers_approved', 'model_output_token_needs'));
