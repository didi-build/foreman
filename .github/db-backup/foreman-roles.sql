-- Foreman's group roles, which the dump's grants and policies name (ADR 0104). pg_dump leaves
-- roles out, so a restore runs this first. test/db/db-backup.test.ts holds it to the migrations.
do $$
declare
  name text;
begin
  foreach name in array array['factory_api', 'factory_app', 'factory_ingest', 'factory_runner'] loop
    if not exists (select from pg_roles where rolname = name) then
      execute format('create role %I nologin', name);
    end if;
  end loop;
end
$$;
