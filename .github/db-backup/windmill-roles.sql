-- Windmill's roles, which its dump's grants and policies name (ADR 0136). Windmill makes them itself
-- in a new database; pg_dump leaves roles out, so a restore runs this first. As Windmill makes them:
-- `windmill_admin` passes the row rules and may act as `windmill_user`. On Windmill's own server the
-- owner, `windmill`, is there already.
do $$
declare
  name text;
begin
  foreach name in array array[
    'windmill', 'windmill_user', 'windmill_admin', 'custom_instance_user',
    'custom_instance_replication_user'
  ] loop
    if not exists (select from pg_roles where rolname = name) then
      execute format('create role %I nologin', name);
    end if;
  end loop;
  alter role windmill_admin bypassrls;
  grant windmill_user to windmill_admin;
end
$$;
