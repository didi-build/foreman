// The fake `RepositoryHealth` for tests: no open pull request, no hole and no finding.
import type { RepositoryHealth } from "../../core/project-health.ts";

export const healthyRepositories = (
  over: Partial<RepositoryHealth> = {},
): RepositoryHealth => ({
  openPulls: async () => [],
  securityHoles: async () => 0,
  codeFindings: async () => 0,
  ...over,
});
