/**
 * Raw DB write/read helpers for the settings table.
 *
 * Each writer persists the value and mirrors it into the in-memory raw cache,
 * so the rest of this request reads its own write. It also bumps the shared
 * `settings_version` so other isolates reload on their next request.
 *
 * `encryptedUpdate` and `plaintextUpdate` lift a writer into the
 * `(key) => (v) => Promise` shape that the generated-string accessors and the
 * wallet settings factories (which take an `EncryptedUpdateFn`) expect, over
 * one shared write path.
 */

import { encrypt } from "#crypto/encryption.ts";
import {
  executeBatchWithoutCacheInvalidation,
  executeWithoutCacheInvalidation,
} from "#db/client.ts";
import { tables } from "#db/select/tables.ts";
import {
  bumpSettingsVersion,
  settingsVersionIncrement,
  syncCache,
} from "#db/settings/cache.ts";
import {
  type StringSettingKey,
  setSnapshotField,
} from "#db/settings/snapshot.ts";
import { recordSettingsLoaded } from "#db/settings-audit.ts";
import type { SqlStatement } from "#db/sql.ts";
import { deleteFrom, insertInto } from "#db/write.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import type { EncryptedUpdateFn } from "#shared/wallets/wallet-settings-types.ts";

/** One settings (key, value) pair. */
type SettingEntry = readonly [key: string, value: string];

/** A batch of settings (key, value) pairs. Shared by every batch write path. */
type SettingsBatch = readonly SettingEntry[];

/** The upsert for one settings key and value. The latest write wins. */
export const settingUpsert = ([key, value]: SettingEntry): SqlStatement =>
  insertInto(tables.settings, { key, value }, { or: "REPLACE" });

/** Notify other isolates after this request mirrors a settings change. */
const afterSettingChange = async (sync: () => void): Promise<void> => {
  sync();
  await bumpSettingsVersion();
};

/** Mirror a committed setting and keep later reads on this request in memory. */
export const syncStoredSetting = (key: string, value: string | null): void => {
  recordSettingsLoaded([key]);
  syncCache((state) => {
    if (value === null) {
      // single-assignment-ignore: removes deleted setting from in-memory cache
      state.values.delete(key);
    } else {
      // single-assignment-ignore: updates stored setting in in-memory cache
      state.values.set(key, value);
    }
    // single-assignment-ignore: marks setting key loaded in cache
    state.loaded.add(key);
  });
};

/** Mirror a setting value already written by a specialised database statement
 * into this isolate's cache, then notify other isolates. */
export const syncWrittenSetting = (key: string, value: string): Promise<void> =>
  afterSettingChange(() => syncStoredSetting(key, value));

/** Publish a committed settings write: mirror the value into this isolate's
 * cache and the encrypted snapshot. For a write whose transaction already
 * bumped the stored version. */
export const publishStoredSetting = (
  key: StringSettingKey,
  value: string,
): void => {
  syncStoredSetting(key, value);
  setSnapshotField(key, value);
};

/** Write a setting to the DB, update the raw cache in-place, and bump the
 *  shared version so other isolates reload on their next request. */
export const writeRaw = async (key: string, value: string): Promise<void> => {
  await executeWithoutCacheInvalidation(settingUpsert([key, value]));
  await syncWrittenSetting(key, value);
};

/** Build a settings batch: the upserts for each (key, value) pair plus the
 *  shared version increment, so every batch write bumps the version. */
const settingsBatchStatements = (values: SettingsBatch): SqlStatement[] => [
  ...values.map(settingUpsert),
  settingsVersionIncrement(),
];

/** Mirror a batch of committed settings writes into the in-memory cache.
 *  Shared by every batch write path. */
const syncWrittenBatch = (values: SettingsBatch): void => {
  recordSettingsLoaded(values.map(([key]) => key));
  syncCache((state) => {
    for (const [key, value] of values) {
      // single-assignment-ignore: updates batch setting in in-memory cache
      state.values.set(key, value);
      // single-assignment-ignore: marks batch setting loaded in cache
      state.loaded.add(key);
    }
  });
};

/** Persist several related settings in one transaction and one version bump. */
export const writeRawBatch = async (values: SettingsBatch): Promise<void> => {
  if (values.length === 0) {
    throw new Error("Cannot write an empty settings batch");
  }
  await executeBatchWithoutCacheInvalidation(settingsBatchStatements(values));
  syncWrittenBatch(values);
};

/** Delete a setting from the DB, drop it from the raw cache, and bump the
 *  shared version so other isolates reload on their next request. */
export const deleteRaw = async (key: string): Promise<void> => {
  await executeWithoutCacheInvalidation(
    deleteFrom(tables.settings).where({ key }),
  );
  await afterSettingChange(() => syncStoredSetting(key, null));
};

/** A (key, value) writer for the settings table. */
type SettingWriter = (key: string, value: string) => Promise<void>;

/**
 * Build a writer that upserts the value via {@link writeRaw}, deleting the row
 * when the value is empty. `encode` transforms the stored value first so both
 * the plaintext (`writeOrDelete`) and encrypted (`writeEncrypted`) writers
 * share the same "empty means delete" branch + version bump + cache sync.
 */
const makeWriter =
  (
    encode: (value: string) => Promise<string> = async (v) => v,
  ): SettingWriter =>
  async (key, value) => {
    if (value === "") return deleteRaw(key);
    await writeRaw(key, await encode(value));
  };

/** Write a setting or delete it if value is empty (plaintext path). */
export const writeOrDelete: SettingWriter = makeWriter();

/** Encrypt then write (empty string deletes the key). */
export const writeEncrypted: SettingWriter = makeWriter(encrypt);

/**
 * Factory: run `writer` then mirror the value into the snapshot. Accepts any
 * string key so it satisfies `EncryptedUpdateFn` for wallet factories.
 * Callers always pass a `CONFIG_KEYS.*` value that is a real snapshot field.
 */
const stringUpdate = async (
  writer: (key: string, value: string) => Promise<void>,
  key: string,
  v: string,
): Promise<void> => {
  await writer(key, v);
  setSnapshotField(key as StringSettingKey, v);
};

const encryptedStringUpdate = bindFirst(stringUpdate)(writeEncrypted);
const plaintextStringUpdate = bindFirst(stringUpdate)(writeOrDelete);

/** Encrypt then write, mirroring the plaintext into the snapshot. */
export const encryptedUpdate: EncryptedUpdateFn = bindFirst(
  encryptedStringUpdate,
);

/** Write (or delete, when empty) a plaintext value, mirroring into snapshot. */
export const plaintextUpdate: EncryptedUpdateFn = bindFirst(
  plaintextStringUpdate,
);
