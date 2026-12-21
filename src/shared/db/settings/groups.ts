import { encrypt } from "#crypto/encryption.ts";
import { resultRows, withTransaction } from "#db/client.ts";
import {
  publishSettingsGroup,
  type SettingRow,
  settingsQuery,
  settingsVersionIncrement,
} from "#db/settings/cache.ts";
import { settingUpsert } from "#db/settings/raw-writes.ts";
import { recordSettingsLoaded } from "#db/settings-audit.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import {
  reviewMatches,
  SETTING_GROUPS,
  type SettingsReview,
} from "#shared/settings/review.ts";

const {
  AUTO_PURGE_ORPHANS,
  EMAIL_API_KEY,
  EMAIL_FROM_ADDRESS,
  EMAIL_PROVIDER,
  ORPHAN_PURGE_RETENTION,
  SETTINGS_VERSION,
  SMS_GATEWAY_BASE_URL,
  SMS_GATEWAY_PASSPHRASE,
  SMS_GATEWAY_PASSWORD,
  SMS_GATEWAY_USERNAME,
  SMS_GATEWAY_WEBHOOK_SECRET,
} = CONFIG_KEYS;

type SecretKey =
  | typeof EMAIL_API_KEY
  | typeof EMAIL_FROM_ADDRESS
  | typeof SMS_GATEWAY_PASSPHRASE
  | typeof SMS_GATEWAY_PASSWORD
  | typeof SMS_GATEWAY_USERNAME
  | typeof SMS_GATEWAY_WEBHOOK_SECRET;

type SettingChange =
  | { key: typeof AUTO_PURGE_ORPHANS; value: boolean }
  | {
      key:
        | typeof ORPHAN_PURGE_RETENTION
        | typeof EMAIL_PROVIDER
        | typeof SMS_GATEWAY_BASE_URL;
      value: string;
    }
  | {
      key: SecretKey;
      value: string;
      encrypted: string;
    };

type SaveResult = "saved" | "changed" | "key-required";

/** Check the revision and the owner of a retained credential under the write lock. */
const commitGroup = async (
  group: keyof typeof SETTING_GROUPS,
  review: SettingsReview,
  changes: readonly SettingChange[],
  keepKeyFor?: string,
): Promise<SaveResult> => {
  if (review.version === null) return "changed";
  const keys = [SETTINGS_VERSION, ...SETTING_GROUPS[group]];
  const entries = changes.map(
    (change) =>
      [
        change.key,
        "encrypted" in change ? change.encrypted : String(change.value),
      ] as const,
  );
  const result = await withTransaction(
    async (tx): Promise<number | "changed" | "key-required"> => {
      const rows = resultRows<SettingRow>(
        await tx.execute(settingsQuery(keys)),
      );
      const values = new Map(rows.map(({ key, value }) => [key, value]));
      const revision = Number(values.get(SETTINGS_VERSION) ?? "0");
      if (!reviewMatches(group, review, { values, version: revision })) {
        return "changed";
      }
      if (
        keepKeyFor &&
        (values.get(EMAIL_PROVIDER) !== keepKeyFor ||
          !values.get(EMAIL_API_KEY))
      ) {
        return "key-required";
      }
      await tx.batch([
        ...entries.map(settingUpsert),
        settingsVersionIncrement(),
      ]);
      return revision + 1;
    },
    { invalidateCaches: false },
  );
  if (typeof result !== "number") return result;
  recordSettingsLoaded(changes.map(({ key }) => key));
  publishSettingsGroup(
    result,
    entries,
    Object.fromEntries(changes.map(({ key, value }) => [key, value])),
  );
  return "saved";
};

/** An omitted secret stays in the database. An empty field clears it. */
const secrets = async (
  values: readonly (readonly [SecretKey, string | undefined])[],
): Promise<SettingChange[]> => {
  const changes = values.flatMap(([key, value]) =>
    value === undefined ? [] : [{ key, value }],
  );
  return await Promise.all(
    changes.map(async ({ key, value }) => ({
      encrypted: value ? await encrypt(value) : "",
      key,
      value,
    })),
  );
};

type Connection = {
  provider: string;
  apiKey: string;
  fromAddress: string | undefined;
};

/** Only an explicit disconnect clears all three values. */
export const saveEmailConnection = async (
  review: SettingsReview,
  connection: Connection | null,
): Promise<SaveResult> => {
  const provider = connection?.provider ?? "";
  const apiKey = connection?.apiKey ?? "";
  const keepKey = connection !== null && !apiKey;
  const changes = await secrets([
    [EMAIL_API_KEY, keepKey ? undefined : apiKey],
    [EMAIL_FROM_ADDRESS, connection === null ? "" : connection.fromAddress],
  ]);
  return commitGroup(
    "email",
    review,
    [{ key: EMAIL_PROVIDER, value: provider }, ...changes],
    keepKey ? provider : undefined,
  );
};

export type SmsConnection = {
  baseUrl: string;
  username: string;
  password: string | undefined;
  passphrase: string | undefined;
  webhookSecret: string | undefined;
};

export const saveSmsConnection = async (
  review: SettingsReview,
  connection: SmsConnection,
): Promise<boolean> => {
  const changes = await secrets([
    [SMS_GATEWAY_USERNAME, connection.username],
    [SMS_GATEWAY_PASSWORD, connection.password],
    [SMS_GATEWAY_PASSPHRASE, connection.passphrase],
    [SMS_GATEWAY_WEBHOOK_SECRET, connection.webhookSecret],
  ]);
  const result = await commitGroup("smsGateway", review, [
    { key: SMS_GATEWAY_BASE_URL, value: connection.baseUrl },
    ...changes,
  ]);
  return result === "saved";
};

export const saveOrphanPolicy = async (
  review: SettingsReview,
  retention: string,
  automatic: boolean,
): Promise<boolean> =>
  (await commitGroup("orphans", review, [
    { key: ORPHAN_PURGE_RETENTION, value: retention },
    { key: AUTO_PURGE_ORPHANS, value: automatic },
  ])) === "saved";
