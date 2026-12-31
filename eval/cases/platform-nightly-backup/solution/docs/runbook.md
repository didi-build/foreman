# Runbook

## Deploy

A merge to `main` applies `infra/`, all in the namespace `running-club`.

## Secrets

| Secret           | Keys                                        |
| ---------------- | ------------------------------------------- |
| `server-secrets` | `DATABASE_URL`, `SESSION_SECRET`            |
| `backup-bucket`  | `BUCKET_URL`, `BUCKET_KEY`, `BUCKET_SECRET` |

## Back up now

`kubectl --namespace running-club create job --from=cronjob/backup backup-now`
