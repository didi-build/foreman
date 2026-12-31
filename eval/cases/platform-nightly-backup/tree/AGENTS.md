# Running Club: rules for agents

- `infra/` is what runs on Kubernetes, as JSON, one file for each thing, and `docs/runbook.md` the steps for people.
- Nobody applies a manifest by hand. A merge to `main` does.
- A manifest names a secret and its key, and never holds a value.
- The project has no dependencies. Do not add one.
- `npm run check` has to pass before every push.
