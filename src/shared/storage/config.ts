// effects: pure
/**
 * Storage configuration lookup (Bunny zone / local path / test overrides).
 * Kept apart from `#shared/storage.ts` so templates checking `isStorageEnabled`
 * never take a network effect.
 */

import { lazyRef } from "#fp";
import { getEnv } from "#shared/env.ts";
import { createScopedValue } from "#shared/request-scoped.ts";

export interface StorageConfig {
  /** Local storage path override for tests. Empty disables local storage. */
  localPath?: string;
  zoneKey: string;
  zoneName: string;
}

const [getTestStorageConfig, storageConfigRef] = lazyRef<StorageConfig | null>(
  () => null,
);

const configOverride = createScopedValue<StorageConfig | null>(
  getTestStorageConfig,
);

/** Run `fn` with an isolated storage configuration (test-only). */
export const runWithStorageConfig = <T>(
  config: StorageConfig,
  fn: () => T,
): T => configOverride.run(config, fn);

/** Set the suite-level storage config for tests (registered in ALLOWED_TEST_HOOKS). */
export function setStorageConfigForTest(config: StorageConfig | null): void {
  storageConfigRef(config);
}

/** Read storage config from call scope, suite default, or environment. */
export const getStorageConfig = (): StorageConfig => {
  const ctx = configOverride.read();
  if (ctx) return ctx;
  return {
    zoneKey: getEnv("STORAGE_ZONE_KEY") || "",
    zoneName: getEnv("STORAGE_ZONE_NAME") || "",
  };
};

const hasBunnyCredentials = (): boolean => {
  const config = getStorageConfig();
  return Boolean(config.zoneName && config.zoneKey);
};

/** Effective local storage path, or null when Bunny CDN is active or none is set. */
export const getLocalStoragePath = (): string | null => {
  if (hasBunnyCredentials()) return null;
  const ctx = configOverride.read();
  if (ctx && "localPath" in ctx) {
    return ctx.localPath || null;
  }
  return getEnv("LOCAL_STORAGE_PATH") || null;
};

/** Active storage backend: "bunny", "local", or "none". */
export const getStorageBackend = (): "bunny" | "local" | "none" => {
  if (hasBunnyCredentials()) return "bunny";
  return getLocalStoragePath() ? "local" : "none";
};

/** Check if image storage is enabled (Bunny CDN or local filesystem). */
export const isStorageEnabled = (): boolean => getStorageBackend() !== "none";
