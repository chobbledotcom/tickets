/**
 * Per-key snapshot resolvers — the load side of `loadKeys`.
 *
 * Each config key can drive one or more snapshot fields, such as COUNTRY →
 * currency/timezone/phone_prefix and PAYMENT_PROVIDER → provider + setting. The
 * appliers take the raw (still-encrypted-for-encrypted-keys) value and either
 * apply it directly (plaintext/special) or decrypt it into the snapshot.
 *
 * `SNAPSHOT_KEYS` is the ordered list of config keys that affect the snapshot.
 * The `ALL_SETTINGS_KEYS` list adds the setup-complete flag for callers that
 * need every setting loaded.
 */

import { decrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import {
  ENCRYPTED_KEY_SET,
  PLAINTEXT_KEY_SET,
} from "#db/settings/accessors.ts";
import {
  type SettingsData,
  setSnapshotField,
  snapshot,
} from "#db/settings/snapshot.ts";
import { DEFAULT_COUNTRY, getCountry } from "#shared/countries.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import {
  DEFAULT_ORPHAN_RETENTION,
  isOrphanRetentionValue,
} from "#shared/orphan-retention.ts";
import type { CatalogueEntry } from "#shared/settings/catalogue.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import {
  ENCRYPTED_KEYS,
  PLAINTEXT_KEYS,
  type StringSettingKey,
} from "#shared/settings/registry.ts";
import {
  type ValueSettingDefinition,
  valueSettingTable,
} from "#shared/settings/values.ts";
import { isPaymentProvider, isPaymentProviderSetting } from "#types";

export { TEMPLATE_KEYS } from "#db/settings/read.ts";

type CountryInfo = ReturnType<typeof getCountry>;
const applyCountryDerived = (info: CountryInfo): void => {
  setSnapshotField("currency", info.currency);
  setSnapshotField("timezone", info.timezone);
  setSnapshotField("phone_prefix", info.phonePrefix);
};

type Applier = (raw: string | undefined) => void;

/** A switch reads as its default unless the row holds the other word exactly.
 *  An absent or garbled row never flips it. */
const storedSwitch = (fallback: boolean, raw: string | undefined): boolean => {
  if (raw === String(!fallback)) return !fallback;
  return fallback;
};

/** A choice reads as the stored value when the setting knows it, and as its
 *  default otherwise. */
const storedChoice = (
  options: readonly string[],
  fallback: string,
  raw: string | undefined,
): string => {
  if (raw !== undefined && options.includes(raw)) return raw;
  return fallback;
};

/** Write one switch or choice into the snapshot from its raw stored value. */
const applyValue = (
  definition: ValueSettingDefinition,
  raw: string | undefined,
): void => {
  const fields = snapshot() as Record<ValueSettingDefinition["key"], unknown>;
  if (definition.kind === "bool") {
    fields[definition.key] = storedSwitch(definition.default, raw);
    return;
  }
  fields[definition.key] = storedChoice(
    definition.options,
    definition.default,
    raw,
  );
};

const valueApplier = bindFirst(applyValue);

/** One applier for each switch and choice, from its registry entry. */
const VALUE_APPLIERS: Record<string, Applier> = valueSettingTable(valueApplier);

/**
 * Per-key resolvers for the non-string snapshot fields. A config key can drive
 * more than one snapshot field (COUNTRY → currency/timezone/phone_prefix and
 * PAYMENT_PROVIDER → provider + setting). `raw` is undefined when the key is
 * absent from the DB, in which case the default is applied.
 */
const CUSTOM_APPLIERS = {
  [CONFIG_KEYS.COUNTRY]: (raw) => {
    const country = raw || DEFAULT_COUNTRY;
    setSnapshotField("country", country);
    applyCountryDerived(getCountry(country));
  },
  // Coerce an absent/garbled value back to the default age, so a bad row can
  // never widen the purge window.
  [CONFIG_KEYS.ORPHAN_PURGE_RETENTION]: (raw) => {
    setSnapshotField(
      "orphan_purge_retention",
      raw && isOrphanRetentionValue(raw) ? raw : DEFAULT_ORPHAN_RETENTION,
    );
  },
  [CONFIG_KEYS.PAYMENT_PROVIDER]: (raw) => {
    setSnapshotField(
      "payment_provider",
      raw && isPaymentProvider(raw) ? raw : null,
    );
    setSnapshotField(
      "payment_provider_setting",
      raw && isPaymentProviderSetting(raw) ? raw : null,
    );
  },
  [CONFIG_KEYS.BOOKING_FEE]: (raw) => {
    setSnapshotField("booking_fee", raw ?? "0");
  },
} satisfies Record<
  Extract<CatalogueEntry, { kind: "snapshot" }>["key"],
  Applier
>;

const SNAPSHOT_APPLIERS: Record<string, Applier> = {
  ...VALUE_APPLIERS,
  ...CUSTOM_APPLIERS,
};

/** Every config key that maps to a snapshot field, in load order. */
export const SNAPSHOT_KEYS: readonly string[] = [
  ...Object.keys(SNAPSHOT_APPLIERS),
  ...PLAINTEXT_KEYS,
  ...ENCRYPTED_KEYS,
];

/**
 * All keys that populate the snapshot plus the setup-complete flag. Equivalent
 * to the former `loadAll` SELECT * in terms of what affects request behaviour.
 * Use in tests and in pre-load bundles that need every setting.
 */
export const ALL_SETTINGS_KEYS: readonly string[] = [
  ...SNAPSHOT_KEYS,
  CONFIG_KEYS.SETUP_COMPLETE,
];

/**
 * Resolve one config key from `values` into the snapshot. Encrypted keys are
 * decrypted (hence async). Plaintext and special keys are synchronous. Keys
 * with no snapshot field (for example SETUP_COMPLETE) are no-ops — they live
 * in the raw cache only.
 */
export const applyKey = async (
  key: string,
  values: Map<string, string>,
): Promise<void> => {
  const applier = SNAPSHOT_APPLIERS[key];
  if (applier) return applier(values.get(key));
  if (ENCRYPTED_KEY_SET.has(key)) {
    const v = values.get(key);
    // Raw settings row for a key the registry declares encrypted — the
    // read-boundary assertion, mirroring col.encrypted's read transform.
    setSnapshotField(
      key as StringSettingKey,
      v ? await decrypt(v as EnvKeyEncrypted) : "",
    );
    return;
  }
  if (PLAINTEXT_KEY_SET.has(key)) {
    setSnapshotField(key as StringSettingKey, values.get(key) ?? "");
  }
};

/** Resolve a batch of keys into the snapshot, decrypting in parallel. */
export const applyKeys = async (
  keys: readonly string[],
  values: Map<string, string>,
): Promise<void> => {
  await Promise.all(keys.map((key) => applyKey(key, values)));
};

export type { SettingsData };
