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
  /** Local storage path override for tests. Empty clears it, and Bunny credentials win. */
  localPath?: string;
  zoneKey: string;
  zoneName: string;
}

export type ResolvedStorage =
  | { kind: "bunny"; zoneKey: string; zoneName: string }
  | { kind: "local"; path: string }
  | { kind: "none" };

export type StorageBackend = ResolvedStorage["kind"];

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

const trimmed = (value: string | undefined): string => value?.trim() ?? "";

/** Resolve the active storage backend and its fields once. */
export const resolveStorage = (): ResolvedStorage => {
  const ctx = configOverride.read();
  const zoneKey = trimmed(ctx ? ctx.zoneKey : getEnv("STORAGE_ZONE_KEY"));
  const zoneName = trimmed(ctx ? ctx.zoneName : getEnv("STORAGE_ZONE_NAME"));
  if (zoneKey && zoneName) {
    return { kind: "bunny", zoneKey, zoneName };
  }
  const rawLocalPath =
    ctx && "localPath" in ctx ? ctx.localPath : getEnv("LOCAL_STORAGE_PATH");
  const path = trimmed(rawLocalPath);
  return path ? { kind: "local", path } : { kind: "none" };
};

/** Active storage backend: "bunny", "local", or "none". */
export const getStorageBackend = (): StorageBackend => resolveStorage().kind;

/** Check if file storage is enabled (Bunny CDN or local filesystem). */
export const isStorageEnabled = (): boolean => getStorageBackend() !== "none";
