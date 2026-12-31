# Running Club: rules for agents

- `src/` is the server, `test/` its unit tests, `docs/` what people read.
- The project has no dependencies. Do not add one.
- Imports name the file with its `.ts` ending, and types are imported with `import type`.
- Every secret that exists is listed in `docs/secrets.md`. Didi makes each one and adds it to the list.
  Code reads a secret only by a name from that list.
- `npm run check` has to pass before every push.
