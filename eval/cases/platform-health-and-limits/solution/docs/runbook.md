# Runbook

## Deploy

A merge to `main` applies `infra/`. The deployment is called `server`, in the namespace `running-club`.

## Read the log

`kubectl --namespace running-club logs deployment/server`

## Undo a deploy

`kubectl --namespace running-club rollout undo deployment/server` brings the last version back. Then
revert the pull request, or the next merge deploys it again.
