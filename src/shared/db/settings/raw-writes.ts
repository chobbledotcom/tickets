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
import { type Expr, valued } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import {
  bumpSettingsVersion,
  markSettingsWritten,
  mergeCacheEntries,
  settingsVersionIncrement,
} from "#db/settings/cache.ts";
import {
  type StringSettingKey,
  setSnapshotField,
} from "#db/settings/snapshot.ts";
import { recordSettingsLoaded } from "#db/settings-audit.ts";
import { type SqlSlot, type SqlStatement, sql, sqlJoin } from "#db/sql.ts";
import { deleteFrom, insertInto } from "#db/write.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import type {
  EncryptedSettingKey,
  PlaintextSettingKey,
} from "#shared/settings/registry.ts";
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
  markSettingsWritten();
  recordSettingsLoaded([key]);
  mergeCacheEntries([[key, value]]);
};

/** Mirror a setting value already written by a specialised database statement
 * into this isolate's cache, then notify other isolates. */
export const syncWrittenSetting = (key: string, value: string): Promise<void> =>
  afterSettingChange(() => syncStoredSetting(key, value));

/** The stored settings version, or 0 when no version row exists. */
export const storedVersion = (): Expr<number> =>
  valued(
    sql`CAST(COALESCE((SELECT value FROM settings WHERE key = ${CONFIG_KEYS.SETTINGS_VERSION}), '0') AS INTEGER)`,
  );

const UNION_ALL = sql` UNION ALL `;

/** Guarded upsert for one or more settings rows alongside a `settings_version`
 *  increment in one SQL statement. Nothing writes when `where` fails. */
export const upsertSettingsWithVersion = (
  entries: readonly (readonly [string, SqlSlot])[],
  where: SqlStatement,
  options: { readonly returning?: boolean } = {},
): SqlStatement => {
  const rows: readonly (readonly [string, SqlSlot])[] = [
    ...entries,
    [CONFIG_KEYS.SETTINGS_VERSION, sql`${storedVersion()} + 1`],
  ];
  const selects = rows.map(([key, value], index) =>
    index === 0
      ? sql`SELECT ${key} AS key, ${value} AS value`
      : sql`SELECT ${key}, ${value}`,
  );
  const returning = options.returning ? sql` RETURNING key, value` : sql``;
  return sql`INSERT INTO settings (key, value)
    SELECT key, value FROM (${sqlJoin(selects, UNION_ALL)})
    WHERE ${where}
    ON CONFLICT(key) DO UPDATE SET value = excluded.value${returning}`;
};

/** The raw cache keeps the stored value. The snapshot needs the plaintext.
 *  Plaintext keys pass one value. Encrypted keys must supply both ciphertext
 *  and plaintext. */
export function publishStoredSetting(
  key: PlaintextSettingKey,
  stored: string,
): void;
export function publishStoredSetting(
  key: EncryptedSettingKey,
  stored: string,
  plain: string,
): void;
export function publishStoredSetting(
  key: StringSettingKey,
  stored: string,
  plain?: string,
): void {
  syncStoredSetting(key, stored);
  setSnapshotField(key, plain ?? stored);
}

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
  markSettingsWritten();
  recordSettingsLoaded(values.map(([key]) => key));
  mergeCacheEntries(values);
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
