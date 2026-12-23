import { encrypt } from "#crypto/encryption.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { queryOneOn } from "#db/on-tx.ts";
import { tables } from "#db/select/tables.ts";
import {
  invalidateVersionProbe,
  settingsVersionIncrement,
} from "#db/settings/cache.ts";
import { settingUpsert, syncStoredSettings } from "#db/settings/raw-writes.ts";
import { setSnapshotField } from "#db/settings/snapshot.ts";
import { STORED_VERSION } from "#db/settings/version.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";
import type { EmailProvider } from "#shared/email/providers.ts";
import { requireValue } from "#shared/required-value.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

const { EMAIL_PROVIDER, EMAIL_API_KEY, EMAIL_FROM_ADDRESS } = CONFIG_KEYS;
const CONNECTION_KEYS = [EMAIL_PROVIDER, EMAIL_API_KEY, EMAIL_FROM_ADDRESS];

type EmailConnectionChange = {
  provider: EmailProvider | "";
  apiKey: string;
  fromAddress: string;
  expectedVersion: number | null | undefined;
};

type ChangeResult = "saved" | "stale" | "key-required";

type ConnectionValue<Stored extends string | null> = {
  key: (typeof CONNECTION_KEYS)[number];
  plain: string;
  stored: Stored;
};

const currentConnection = async (tx: TxScope) =>
  requireValue(
    await queryOneOn<{ provider: string | null; version: number }>(
      sql`SELECT (SELECT setting.value FROM settings AS setting
        WHERE setting.key = ${EMAIL_PROVIDER}) AS provider,
        ${STORED_VERSION} AS version`,
      tx,
    ),
    "Missing email connection state",
  );

const encryptedValue = async (
  key: ConnectionValue<string>["key"],
  plain: string,
): Promise<ConnectionValue<string>[]> =>
  plain === "" ? [] : [{ key, plain, stored: await encrypt(plain) }];

const connectionWrite = async ({
  apiKey,
  fromAddress,
  provider,
}: EmailConnectionChange) => {
  if (provider === "") {
    return {
      statements: [deleteFrom(tables.settings).where({ key: CONNECTION_KEYS })],
      values: CONNECTION_KEYS.map((key) => ({ key, plain: "", stored: null })),
    };
  }
  const [credentials, sender] = await Promise.all([
    encryptedValue(EMAIL_API_KEY, apiKey),
    encryptedValue(EMAIL_FROM_ADDRESS, fromAddress),
  ]);
  const values: ConnectionValue<string>[] = [
    { key: EMAIL_PROVIDER, plain: provider, stored: provider },
    ...credentials,
    ...sender,
  ];
  return {
    statements: values.map(({ key, stored }) => settingUpsert([key, stored])),
    values,
  };
};

const saveInTransaction = async (
  tx: TxScope,
  change: EmailConnectionChange,
  statements: SqlStatement[],
): Promise<ChangeResult> => {
  const current = await currentConnection(tx);
  if (
    change.expectedVersion !== undefined &&
    change.expectedVersion !== current.version
  ) {
    return "stale";
  }
  if (
    change.provider !== "" &&
    change.provider !== current.provider &&
    change.apiKey === ""
  ) {
    return "key-required";
  }
  await tx.batch([...statements, settingsVersionIncrement()]);
  return "saved";
};

/** Save or remove the provider, key and sender as one change. */
export const writeEmailConnection = async (
  change: EmailConnectionChange,
): Promise<ChangeResult> => {
  const { statements, values } = await connectionWrite(change);
  const result = await withTransaction(
    (tx) => saveInTransaction(tx, change, statements),
    { invalidateCaches: false },
  );
  if (result === "saved") {
    invalidateVersionProbe("write");
    syncStoredSettings(values.map(({ key, stored }) => [key, stored]));
    for (const { key, plain } of values) setSnapshotField(key, plain);
  }
  return result;
};
