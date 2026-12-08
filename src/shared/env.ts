// effects: pure
/**
 * Environment variable abstraction for cross-runtime compatibility.
 * Works in both Deno (local development) and Bunny Edge (production):
 * - Deno uses Deno.env.get().
 * - Bunny Edge uses process.env (Node.js compatibility).
 *
 * In Deno, process.env is a proxy over Deno.env and shares the same backing
 * store, so the test overlay (`withEnv`) updates both.
 */

import { requireValue } from "#shared/required-value.ts";

declare const Deno:
  | { env: { get(key: string): string | undefined } }
  | undefined;

/** Augment globalThis to include optional process.env (Bunny Edge runtime). */
declare const process: { env: Record<string, string | undefined> } | undefined;

/**
 * Get an environment variable value.
 * Checks process.env first (Bunny Edge), then falls back to Deno.env (local dev).
 */
export function getEnv(key: string): string | undefined {
  if (process?.env && key in process.env) {
    return process.env[key];
  }
  return requireValue(Deno, "Deno runtime is unavailable").env.get(key);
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
