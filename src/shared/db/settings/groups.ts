import { encrypt } from "#crypto/encryption.ts";
import { resultRows, withTransaction } from "#db/client.ts";
import {
  mergeCacheEntries,
  type SettingRow,
  settingsQuery,
  settingsVersionIncrement,
} from "#db/settings/cache.ts";
import { settingUpsert } from "#db/settings/raw-writes.ts";
import { setSnapshotField } from "#db/settings/snapshot.ts";
import { recordSettingsLoaded } from "#db/settings-audit.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

const {
  AUTO_PURGE_ORPHANS,
  EMAIL_API_KEY,
  EMAIL_FROM_ADDRESS,
  EMAIL_PROVIDER,
  ORPHAN_PURGE_RETENTION,
  SETTINGS_VERSION,
} = CONFIG_KEYS;

type SettingChange =
  | { key: typeof AUTO_PURGE_ORPHANS; value: boolean }
  | {
      key: typeof ORPHAN_PURGE_RETENTION | typeof EMAIL_PROVIDER;
      value: string;
    }
  | {
      key: typeof EMAIL_API_KEY | typeof EMAIL_FROM_ADDRESS;
      value: string;
      encrypted: string;
    };

type SaveResult = "saved" | "changed" | "key-required";

/** Check the revision and the owner of a retained credential under the write lock. */
const commitGroup = async (
  version: number | null,
  changes: readonly SettingChange[],
  keepKeyFor?: string,
): Promise<SaveResult> => {
  if (version === null) return "changed";
  const keys = keepKeyFor
    ? [SETTINGS_VERSION, EMAIL_PROVIDER, EMAIL_API_KEY]
    : [SETTINGS_VERSION];
  const entries = changes.map(
    (change) =>
      [
        change.key,
        "encrypted" in change ? change.encrypted : String(change.value),
      ] as const,
  );
  const result = await withTransaction(
    async (tx): Promise<SaveResult> => {
      const rows = resultRows<SettingRow>(
        await tx.execute(settingsQuery(keys)),
      );
      const current = Object.fromEntries(
        rows.map(({ key, value }) => [key, value]),
      );
      if (Number(current[SETTINGS_VERSION] ?? "0") !== version)
        return "changed";
      if (
        keepKeyFor &&
        (current[EMAIL_PROVIDER] !== keepKeyFor || !current[EMAIL_API_KEY])
      ) {
        return "key-required";
      }
      await tx.batch([
        ...entries.map(settingUpsert),
        settingsVersionIncrement(),
      ]);
      return "saved";
    },
    { invalidateCaches: false },
  );
  if (result === "saved") {
    recordSettingsLoaded(changes.map(({ key }) => key));
    mergeCacheEntries(entries);
    for (const { key, value } of changes) setSnapshotField(key, value);
  }
  return result;
};

const secret = async (
  key: typeof EMAIL_API_KEY | typeof EMAIL_FROM_ADDRESS,
  value: string,
): Promise<SettingChange> => ({
  encrypted: value ? await encrypt(value) : "",
  key,
  value,
});

type Connection = {
  provider: string;
  apiKey: string;
  fromAddress: string;
};

/** Only an explicit disconnect clears all three values. */
export const saveEmailConnection = async (
  version: number | null,
  connection: Connection | null,
): Promise<SaveResult> => {
  const provider = connection?.provider ?? "";
  const apiKey = connection?.apiKey ?? "";
  const fromAddress = connection?.fromAddress ?? "";
  const keepKey = connection !== null && !apiKey;
  const changes = await Promise.all([
    ...(!keepKey ? [secret(EMAIL_API_KEY, apiKey)] : []),
    ...(!connection || fromAddress
      ? [secret(EMAIL_FROM_ADDRESS, fromAddress)]
      : []),
  ]);
  return commitGroup(
    version,
    [{ key: EMAIL_PROVIDER, value: provider }, ...changes],
    keepKey ? provider : undefined,
  );
};

export const saveOrphanPolicy = async (
  version: number | null,
  retention: string,
  automatic: boolean,
): Promise<boolean> =>
  (await commitGroup(version, [
    { key: ORPHAN_PURGE_RETENTION, value: retention },
    { key: AUTO_PURGE_ORPHANS, value: automatic },
  ])) === "saved";
