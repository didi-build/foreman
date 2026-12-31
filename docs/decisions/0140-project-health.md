# 0140. Project health on the Work page

- **Status:** the look and the place are Didi's, 2026-12-30 (D-662). How it is read (D-662, D-663) and how a fix starts (D-664, D-665) is the implementing agent's; merging its pull request accepts it.
- **Date:** 2026-12-30
- **Related:** D-127, D-299, D-348, D-365, D-381, D-649, [ADR 0113](./0113-github-evidence-ingestion.md), [ADR 0126](./0126-app-server.md), [ADR 0132](./0132-insights-graphs.md)

## Summary for Didi

- On top of Work you see what is broken in your projects as one large tile. Everything else is a small, quiet tile.
- It covers version updates and other open pull requests, whether main passes its checks, known security holes, and the code scan.
- Foreman looks at GitHub every two hours. It costs nothing more.
- **What it needs from you:** accept two more read permissions for `foreman-runner` on GitHub. Until then Security and Code scan say "Off".

## Context

Didi, 2026-12-29: "it would be also good to see [...] project health, and, like, in a specific project, we see the health of that. So, like, repo health, code scans, open PRs, just, like, at a glance, the things that need attending to."

Version updates wait on GitHub, some with failed checks, and nothing in the app says so. Three rounds of drawings showed that a list of every check is too much to take in. Didi picked one large tile for what is broken and small ones for the rest, and put them on top of Work.

## Decision

1. **The reconcile flow reads GitHub and stores one row per project (D-662).** `src/core/project-health.ts` runs at the end of every pass, in dry run and under the kill switch too, because it only reads. All projects are read at the same time, so the pass gets a second or two longer.
   - Rejected: the app's service asking GitHub. It holds no GitHub key and should not get one.
   - Rejected: only the daily check. An update that Didi merged would stay on the page until the next morning.
   - Rejected: updating it from GitHub's events. It would start more flows, and two hours is soon enough.
2. **The service sends facts, and the app finds the words.** Per project: whether main passes, the open pull requests, the number of security holes and of code findings, and when it was read. A fact that is not known is null, never zero.
3. **Only what Didi can act on counts.**
   - Drafts are left out. So are the factory Apps' own pull requests: the plan they belong to shows them.
   - Pull requests from forks are left out. Anyone can open one, and its title would show in Didi's app.
   - A security hole counts when it is high or critical and in what the project ships, not in a build tool. On 2026-12-29 every known hole in our repositories was in a build tool.
   - A code finding counts when it is high or critical, or an error where the rule has no such level.
4. **The runner App may read two more things (D-663):** "Dependabot alerts" and "Code scanning alerts". Each read has its own token for one repository and that one permission. GitHub refuses the token until Didi accepts the permission, which reads as off, as does a repository where GitHub does not look.
5. **A project that cannot be read keeps its last row,** and the pass names it under `problems`. The others go on.

6. **"Fix it", or asking for a fix in words, opens a thread in that project (D-664).** On 2026-12-31 the main chat answered Didi's tap with "I can't fix anything from here": its instructions let it open threads for new ideas only, and it was told nothing about what is broken.
   - The main chat and the threads now read what is broken on GitHub, from the same row as the tiles.
   - In the thread the Developer gives a view and Product writes the plan without asking Didi anything. "Build it" starts it, as for any plan, so nothing is spent on a build before Didi's tap.
   - The builders bring a failing pull request's changes into their own branch and open one that replaces it. They push to no branch but their own, and no check is weakened.
   - Rejected: starting the build from "Fix it" itself. It would skip the plan and its approval, which every build has.
   - Rejected: a separate route for the button. A fix that Didi types has to work too, and one way is enough.
7. **Plain code keeps the chat from standing still and from miscounting (D-665).** The model is given the complete, counted list of what needs Didi, and Didi's newest message again after the lists. A turn of Product that only promises a next step is refused, and the model tries again.

## Constraints

- No new write permission, no new key and no new cost. The repositories are public, so GitHub's scans are free (D-348).
- Nothing is built, merged or fixed without Didi's "Build it".
- CodeQL does not read Dart, so it does not cover most of the Android app.

## How success is judged

- Didi sees in one look whether something is broken, and where.
- A failed update shows within two hours, and is gone within two hours of its merge.
- One repository that cannot be read hides no other.

## Consequences

- The reconcile pass makes about 25 more requests per project, far below GitHub's limit.
- An App with the two permissions can read about holes that are not public. The app shows only how many there are.
