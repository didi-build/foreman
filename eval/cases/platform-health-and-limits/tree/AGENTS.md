# Running Club: rules for agents

- `src/` is the server, `infra/` what runs it on Kubernetes, as JSON, and `docs/runbook.md` the steps for people.
- Nobody applies a manifest by hand. A merge to `main` does.
- Never change or remove `infra/database.json` without Didi: it holds the club's data.
- The project has no dependencies. Do not add one.
- `npm run check` has to pass before every push.
