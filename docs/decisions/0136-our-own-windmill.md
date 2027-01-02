# 0136. Foreman's own Windmill

- **Status:** accepted on 2026-12-28 for the server, the disk and the free edition (D-638). Merging its pull request accepts how it is done (D-640 to D-675).
- **Date:** 2026-12-28
- **Related:** D-163, D-337, D-453, D-637, N-107, O-123, [ADR 0106](./0106-agent-execution-environment.md), [ADR 0130](./0130-merge-approves-the-deploy.md)

## Summary for Didi

- Foreman gets its own Windmill, on a new server, with the free edition only. Runs no longer cost anything each.
- The server and a disk cost about 25 USD a month. Windmill Cloud, about 30 USD a month, ends two quiet weeks after the switch-over.
- Windmill's data is on a disk of its own. Replacing the server, updating its system or updating Windmill does not touch it.
- **What it needs from you now:** nothing. You are asked again before the switch-over.

## Context

December was a quiet month for the agents, and Windmill Cloud still counted close to 30,000 executions. Each further 10,000 is another 10 USD, so the cost grows with the work Foreman does.

Didi, 2026-12-28: "I think we need to move now before we start actually ramping up agent usage", and "I only want to use the free version". Didi also asked what happens to the data when the server has an issue or its images are updated: "I'm worried the data would be lost".

A trial with Windmill 1.921.2 on 2026-12-28 showed that the free edition does all that Foreman uses, once each flow is uploaded as an ordinary script (D-637).

## Decision

1. **A node pool of its own in the cluster we have (D-640).** Replaced by item 9 on 2026-12-31. One server of 2 processors and 4 GB, labelled and tainted `foreman/pool=windmill`, in Toronto. Deploys, checks, firewall and updates are the ones the cluster already has.
   - Rejected: the platform's server. It has too little free memory, and a busy flow would slow the services down.
   - Rejected: a separate server outside the cluster. It would need its own updates, access and deploys.
2. **One pod with Postgres, the server and three workers (D-641).** Postgres listens on a socket in a folder that only this pod has, and on no network address. So there is no database password. Kubernetes starts Postgres first and stops it last.
   - Rejected: Postgres in its own pod. It would need a password and a network opening, and with one server it would not be any safer.
   - Rejected: Windmill's all-in-one mode. It runs one job at a time.
   - A flow's code could reach Windmill's database through the socket. That is so in every layout where workers read the database themselves. All flows come from this repository through a reviewed pull request.
3. **The data on a retained disk (D-642).** The claim uses DigitalOcean's class that keeps the disk when its claim is deleted. The pod is replaced by stopping the old one first, since the disk takes one pod at a time. Windmill is away for about a minute then. The services already live with that: the reconcile pass picks up a start that failed.
4. **A look and a clean-up every night (D-644).** A GitHub Actions job checks that the pod is ready, that every worker answers and that the disk is at most 80% full. A failed check fails the run, and GitHub emails it. The job then empties script versions that a newer one replaced and that are more than 14 days old, as Windmill's own "delete script" does. It keeps a version that an unfinished job still uses. Every version's code stays in git. The same check runs after each change to the cluster.
5. **The address windmill.didi.build (D-645).** Didi, 2026-12-28: "Yes, put it online". It is one more route on the tunnel we have, so the server opens no port, and only the tunnel's pod may call Windmill. First a job replaces the login that every new Windmill comes with by Didi's own password, a secret of the `platform` environment. Windmill checks that password and its own tokens, so the tunnel passes every path.
6. **A backup every night (D-647).** The nightly job dumps Windmill's database inside its pod, restores the dump into an empty Postgres of the same version, encrypts it to Didi's public key and puts it in the private bucket `foreman-backups`, folder `windmill`. The clean-up of old versions comes after it. The database holds the flows' secrets, encrypted with a key that is in the same database, so the backup's own encryption is what protects them.
7. **A job copies the flows' values from Windmill Cloud (D-648).** The plan had Didi paste about 20 keys and ids by hand. Instead, a job that only Didi can start reads each variable `flows/windmill.yaml` names from Windmill Cloud, writes it to our own Windmill through the cluster, reads it back and compares. It needs one new key: a Windmill Cloud token that can only read `f/foreman/*`. The values pass through the job's memory and a private temporary folder, and the log shows paths only.
   - Rejected: copying by hand. It is slow, and one slip breaks a flow after the switch-over.
   - Rejected: exporting Windmill Cloud's workspace to a file. The file would hold every key.
   - The job and its token go away with Windmill Cloud.
8. **Until the switch-over, each deploy goes to both (D-674).** The deploy uploads the same scripts to Windmill Cloud and then to our own Windmill, where new schedules are paused. So nothing runs twice, and both hold the same code on the day of the switch-over. Our own takes a deploy token with the same narrow limits as the other's.

9. **Windmill moves to the platform's server (D-675).** This replaces decision 1. Didi, 2026-12-31: "I like the idea of putting windmill on the platform server. so we would have 2 servers: one always on and one on demand", with "give chat priority and utilize queues so if we are approaching a threshold, work is queued instead of running in parallel".
   - Real jobs need little. From December 14 to 31, Windmill Cloud ran a job in under 1% of the time, more than two at once for 14 seconds in all, and none used over 318 MB.
   - So Windmill gets two workers instead of three. The rest waits in its queue. Its memory limits add up to 1,792 MiB, which is what the server had free next to the services on December 28 to 31. The free edition cannot hold jobs back by memory in use, and a fixed number of workers is easier to reason about.
   - The chat comes first. When both want the processor, the services get four times Windmill's share. When memory runs short, Windmill's lowest priority makes Kubernetes stop it first.
   - The move happens while our own Windmill is still empty. A job then runs heavy made-up work and times the app's service. It passed on 2026-12-31: six jobs of 320 MB, two at once, and 19 of 20 requests to the app's service were answered within 98 ms, against 93 ms before. So Windmill's own server goes away, which saves 24 USD a month. Had it failed, one server of 8 GB (42 USD) would have replaced the two of 4 GB (48 USD), which Didi agreed to on 2026-12-31. The test did not include a chat's reply from its model, which DeepInfra makes, and real work is watched after the switch-over.
   - Rejected: switching over first and combining later. Windmill would then move while Foreman depends on it.
   - Rejected: a small server for the chat only. It would not be cheaper, and the limits above protect the chat on the shared one.

10. **The switch-over is one change (D-684).** The settings file names windmill.didi.build, so the services, the deploy and the runner's token job all use it, and the second upload of decision 8 ends. Every key is new and put into our own Windmill by hand, so the copy of decision 7 is never run. Before the merge: the folder, the flows' secrets and ids, and the six tokens with the first hosting runbook's scopes are in place, and the schedules on Windmill Cloud are paused. The deploy then creates the schedules switched on. After it, Didi starts the Platform workflow with `cluster_secrets` and `runner_token`. Windmill Cloud is not kept for two quiet weeks: without working keys it could not take over.

## Constraints

- The free edition only. Nothing may depend on a paid feature.
- Images are pinned by version and digest. Postgres stays on major version 18: a newer major cannot read its files, and needs a dump and a restore.
- An infrastructure plan that deletes or replaces something still stops until Didi starts it by hand (ADR 0130).

## Still to come

- A backup before each Windmill update: start the nightly job by hand.
- Replacing the server on purpose, with data on it, before the switch-over.

## How success is judged

- After the server is replaced on purpose, every script, schedule, variable and past run is still there.
- A full round of the flows succeeds on it before Windmill Cloud is left.
- Windmill Cloud is cancelled and the month's bill for running flows is the server and its disk only.
