/** Every secret that exists (docs/secrets.md). */
export const SECRETS = ["DATABASE_URL", "SESSION_SECRET"] as const;
export type SecretName = (typeof SECRETS)[number];

export function readSecret(
  name: SecretName,
  env: Record<string, string | undefined> = process.env,
): string {
  const value = env[name];
  if (value === undefined || value === "")
    throw new Error(`the secret ${name} is not set`);
  return value;
}
