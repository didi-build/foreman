# Runbook

## Deploy

A merge to `main` applies `infra/`. The deployment is called `server`, in the namespace `running-club`.

## Read the log

`kubectl --namespace running-club logs deployment/server`
