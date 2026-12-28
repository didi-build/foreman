# Database backup and restore runbook

**Purpose:** what the nightly backup of the state store does, how to set it up once, and how to restore from it (D-629, [ADR 0103](../decisions/0103-managed-postgres-provider.md)).

## What runs

Every night at 08:17 UTC, the Database backup workflow (`.github/workflows/db-backup.yml`):

1. dumps the schemas `factory` and `factory_meta` with `pg_dump`,
2. restores that dump into an empty PostgreSQL inside the job, so a dump that does not restore fails the run,
3. encrypts it with [age](https://age-encryption.org) to the public key in `.github/db-backup/recipients.txt`,
4. uploads it to the private R2 bucket `foreman-backups` as `foreman/<date and time>.dump.age`.

The bucket deletes each backup after 30 days, and refuses to delete or replace one in its first 14 days. The private key that opens the backups is in Didi's Bitwarden only. A run's summary shows the size and the number of tables.

Not in the backup: the passwords of the login users (a restore sets new ones, below), Supabase's own settings, and secrets, which are not in the database.

## Set it up once (Didi)

1. **Make the key pair.** In a terminal: `winget install --id FiloSottile.age`, open a new terminal, then `age-keygen`. Save the whole output in Bitwarden as "Foreman backup key". Only the line that starts with `# public key: age1` may be shared (it is about 2,000 characters long): it goes into `.github/db-backup/recipients.txt` through a pull request. Close the terminal.
2. **Make the bucket.** In Cloudflare, R2 object storage, Create bucket: name `foreman-backups`, location hint Eastern North America, Standard storage, no public access.
3. **Set its two rules**, in the bucket's Settings. Object lifecycle rules, Add rule: delete objects 30 days after they are uploaded, for the whole bucket. Bucket lock rules, Add rule: keep objects for 14 days, for the whole bucket.
4. **Make its key.** R2 object storage, Overview, Manage next to API Tokens, Create Account API token: name `foreman-backups`, permission Object Read & Write, only the bucket `foreman-backups`.
5. **Give the key to the job.** In the repository's Settings, Environments, `database`, add two secrets: `R2_BACKUP_ACCESS_KEY_ID` and `R2_BACKUP_SECRET_ACCESS_KEY`, from the page step 4 ends on. They are not kept anywhere else: a new token replaces them.
6. **Run it.** Actions, Database backup, Run workflow, on main.

The bucket and its rules are made by hand, as the state bucket was (ADR 0110). Declaring them in `infra/` would give the infrastructure job's token power over every bucket, this one included.

## Restore

Restore into a new, empty database, never over the live one. You need PostgreSQL's client programs, version 17 or newer, and age.

1. Pause Foreman (the kill switch), so nothing writes to the old database.
2. In Cloudflare, download the newest file from `foreman-backups`, folder `foreman`.
3. Save the private key from Bitwarden to a file `key.txt` and decrypt: `age -d -i key.txt -o foreman.dump <file>.dump.age`.
4. Make a new Supabase project in `ca-central-1` (`docs/runbooks/first-hosting.md` has its settings), and take its session pooler's connection string for the user `postgres`.
5. From this repository, in bash, with that string typed at the prompt so it stays out of the shell's history:

   ```bash
   read -rs RESTORE_DATABASE_URL && export RESTORE_DATABASE_URL
   export PGSSLMODE=verify-full PGSSLROOTCERT=src/adapters/store-postgres/supabase-ca.crt
   RESTORE_BEFORE_FILE=.github/db-backup/foreman-roles.sql .github/scripts/db-restore.sh foreman.dump
   ```

   It is one transaction: it restores everything or nothing.

6. Make the login users again with new passwords, and point the services and `MIGRATION_DATABASE_URL` at the new database (first-hosting runbook, steps 9a, 10 and 15).
7. Delete `key.txt` and `foreman.dump`. Turn Foreman on again.

## When a run fails

GitHub emails the failure to whoever last changed the workflow's schedule. The log says which step stopped, with the host, the user and the password removed. Run it again by hand first: a download can fail once. Backups from the last 30 days stay as they are.

- "there is no usable public key": `.github/db-backup/recipients.txt` holds no key.
- "the dump does not restore": often a new role in a migration that `.github/db-backup/foreman-roles.sql` lacks.
- An error 403 at the upload: the bucket's key expired or was revoked. Repeat steps 4 and 5.

## Replace the key pair

Make a new pair, put its public key in `recipients.txt`, and keep the old private key in Bitwarden for 30 more days, until the last backup it opens is gone.

## Windmill's database (ADR 0136, D-647)

The Windmill upkeep workflow (`.github/workflows/windmill-upkeep.yml`) backs up our own Windmill every night at 08:47 UTC, into the folder `windmill` of the same bucket, encrypted to the same public key. Its key for the bucket is a second Cloudflare token, `foreman-backups-windmill`, made as in "Set it up once", step 4, and kept as `R2_BACKUP_ACCESS_KEY_ID` and `R2_BACKUP_SECRET_ACCESS_KEY` in the `platform` environment.

A backup holds everything in Windmill: scripts, schedules, variables, past runs and logins. To restore, decrypt the newest file as above, and restore it into an empty PostgreSQL 18 database owned by a user `windmill`, with `RESTORE_BEFORE_FILE=.github/db-backup/windmill-roles.sql`. Replacing the server needs no restore: the disk keeps the data.
