// effects: pure
/**
 * Read environment variables across Deno and Bunny Edge.
 *
 * Both runtimes expose environment variables through `process.env`. In Deno,
 * `process.env` proxies `Deno.env`, so the test overlay (`withEnv`) updates
 * it too.
 */

declare const process: { env: Record<string, string | undefined> };

/** Return one environment variable value, or undefined if unset. */
export function getEnv(key: string): string | undefined {
  return process.env[key];
}

/**
 * Get a required environment variable, throwing if not set.
 * Use this instead of `getEnv(key) as string` when the variable must exist.
 */
export function requireEnv(key: string): string {
  const value = getEnv(key);
  if (value === undefined) {
    throw new Error(`Required environment variable ${key} is not set`);
  }
  return value;
}

/** Reader for an env var that is enabled only when set to `"true"`. */
export const envFlag =
  (key: string): (() => boolean) =>
  () =>
    getEnv(key) === "true";
