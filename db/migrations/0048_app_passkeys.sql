-- 0048: passkeys for the app (ADR 0126, slice 3c, D-393). Never edit an earlier migration; add a
-- new one instead. A privileged change for Didi's review.
--
-- One row per device Didi registers. A passkey's public key is not a secret, and the private one
-- never leaves the device. A removed passkey keeps its row and signs nobody in, so the role needs
-- no right to delete.
create table factory.app_passkeys (
  id text primary key check (id ~ '^[A-Za-z0-9_-]+$' and length(id) <= 1400),
  public_key bytea not null,
  -- The device's own count of its uses. Some devices always say 0.
  counter bigint not null check (counter >= 0),
  -- How a browser can reach it, for example `internal`. Only a hint for the browser.
  transports text[] not null,
  -- What Didi called the device.
  name text not null check (length(name) between 1 and 60),
  created_at timestamptz not null,
  last_used_at timestamptz,
  removed_at timestamptz
);
alter table factory.app_passkeys enable row level security;
create policy runner_all on factory.app_passkeys for all to factory_runner
  using (true) with check (true);
create policy app_all on factory.app_passkeys for all to factory_app
  using (true) with check (true);
grant select, insert on factory.app_passkeys to factory_app;
grant update (counter, last_used_at, removed_at) on factory.app_passkeys to factory_app;

-- A session started with a passkey, or in which one was registered, belongs to that passkey, so
-- removing a lost device's passkey also signs the device out.
alter table factory.app_sessions add column passkey_id text references factory.app_passkeys (id);
alter table factory.app_sessions drop constraint app_sessions_signed_in_with_check;
alter table factory.app_sessions add constraint app_sessions_signed_in_with_check
  check (signed_in_with in ('google', 'passkey'));
alter table factory.app_sessions add constraint app_sessions_passkey_named
  check (signed_in_with <> 'passkey' or passkey_id is not null);
grant update (passkey_id) on factory.app_sessions to factory_app;
