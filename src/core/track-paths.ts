// Which paths of a repository are infrastructure (D-264): `infra/` and the deploy configuration at
// the root. Triage's track rule (./triage.ts) and the Council's cast (./council-cast.ts) share it.
// Pure.

/** Deploy configuration at the repository root: the Workers config files (wrangler). */
const DEPLOY_CONFIG = /^wrangler(\.[a-z]+)?\.(json|jsonc|toml)$/;

export const isInfraPath = (path: string): boolean =>
  path === "infra" || path.startsWith("infra/") || DEPLOY_CONFIG.test(path);
