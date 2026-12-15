// effects: pure
/**
 * In-memory snapshot of every setting — pre-resolved so request handlers can
 * read synchronously. Populated by `loadKeys`. Reset to defaults by
 * `invalidateCache`.
 *
 * The snapshot bridges the async load path and the sync getter API. Each
 * settings write mirrors its new value into the snapshot so the rest of the
 * request sees changes without re-loading.
 */

import type { KeyEncrypted, OwnerKeyEncrypted } from "#crypto/sealed.ts";
import { publicPageValue } from "#db/public-page-reads.ts";
import { recordSettingRead } from "#db/settings-audit.ts";
import { DEFAULT_COUNTRY } from "#shared/countries.ts";
import { DEFAULT_ORPHAN_RETENTION } from "#shared/orphan-retention.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import {
  ENCRYPTED_KEYS,
  PLAINTEXT_KEYS,
  type StringSettingKey,
} from "#shared/settings/registry.ts";
import {
  VALUE_SETTING_DEFAULTS,
  type ValueSettings,
} from "#shared/settings/values.ts";
import { DEFAULT_TIMEZONE } from "#shared/timezone-default.ts";
import type {
  PaymentProviderSetting,
  PaymentProviderType,
  SuperuserChoice,
} from "#types";

export type { StringSettingKey };

/** Snapshot fields whose stored value is a sealed string held verbatim. The
 * bulk-email draft is owner-key ciphertext, and the owner private key is
 * KeyEncrypted under DATA_KEY. Empty string still means "no value". The public
 * key is a plain JWK string. */
type SealedSettingFields = {
  bulk_email_draft: OwnerKeyEncrypted | "";
  wrapped_private_key: KeyEncrypted | "";
};

/** All string setting fields: empty string means "no value". Fields listed in
 * {@link SealedSettingFields} carry their sealed type. The rest are plain. */
type StringSettingFields = {
  [K in StringSettingKey]: K extends keyof SealedSettingFields
    ? SealedSettingFields[K]
    : string;
};

/** Generate empty-string defaults for every string setting field. */
const stringSettingDefaults = Object.fromEntries(
  [...PLAINTEXT_KEYS, ...ENCRYPTED_KEYS].map((k) => [k, ""]),
) as StringSettingFields;

/** Snapshot fields with a load rule of their own. */
type SpecificFields = {
  country: string;
  payment_provider: PaymentProviderType | null;
  payment_provider_setting: PaymentProviderSetting | null;
  booking_fee: string;
  superuser_choice: SuperuserChoice;
  currency: string;
  timezone: string;
  phone_prefix: string;
  orphan_purge_retention: string;
};

/**
 * Full settings snapshot type.
 *
 * @unread-fields dynamic-read: settingsRead reads snapshot keys via snap in
 * src/shared/db/settings/read.ts.
 */
export type SettingsData = SpecificFields & ValueSettings & StringSettingFields;

/** The values of a snapshot before its first load. */
const defaults: Readonly<SettingsData> = {
  booking_fee: "0",
  country: DEFAULT_COUNTRY,
  currency: "GBP",
  orphan_purge_retention: DEFAULT_ORPHAN_RETENTION,
  payment_provider: null,
  payment_provider_setting: null,
  phone_prefix: "+44",
  timezone: DEFAULT_TIMEZONE,
  ...VALUE_SETTING_DEFAULTS,
  ...stringSettingDefaults,
  superuser_choice: "",
};

const snapshotStore = publicPageValue<SettingsData>(() => ({ ...defaults }));

export const snapshot = (): SettingsData => snapshotStore.current();

/** Reset both the shared snapshot and any active public-render snapshot. */
export const resetSnapshot = (): void => {
  snapshotStore.clearAll((fields) => {
    Object.assign(fields, defaults);
  });
};

/** Type-safe setter for a single snapshot field. */
export const setSnapshotField = <K extends keyof SettingsData>(
  key: K,
  value: SettingsData[K],
): void => {
  snapshot()[key] = value;
};

/** Snapshot keys whose value is a boolean. */
export type BoolSettingKey = {
  [K in keyof SettingsData]: SettingsData[K] extends boolean ? K : never;
}[keyof SettingsData];

/** Test overrides — survive invalidateCache(), cleared by clearTestOverrides().
 *
 * Backed by a small mutable record held in this module. The namespace's
 * `setForTest`/`clearTestOverride` fetch the record through `getTestOverrides`
 * and mutate it directly. `clearTestOverrides` swaps it for a fresh empty
 * record. */
const testOverrideStore = (() => {
  let overrides: Record<string, unknown> = {};
  return {
    clear(): void {
      overrides = {};
    },
    get(): Record<string, unknown> {
      return overrides;
    },
  };
})();

export const getTestOverrides = (): Record<string, unknown> =>
  testOverrideStore.get();

export const clearTestOverrides = testOverrideStore.clear;

/**
 * Snapshot fields that derive from a different config key, for the read audit.
 * Country drives currency, timezone, and phone_prefix. The payment-provider
 * setting shares PAYMENT_PROVIDER's row. Every other field equals its config key.
 */
const AUDIT_KEY_OVERRIDES: Record<string, string> = {
  currency: CONFIG_KEYS.COUNTRY,
  payment_provider_setting: CONFIG_KEYS.PAYMENT_PROVIDER,
  phone_prefix: CONFIG_KEYS.COUNTRY,
  timezone: CONFIG_KEYS.COUNTRY,
};

/** Map a snapshot field name to the config key whose load satisfies it. */
const auditKeyFor = (field: string): string =>
  AUDIT_KEY_OVERRIDES[field] ?? field;

/** Read a snapshot value, checking test overrides first. */
export const snap = <K extends keyof SettingsData>(key: K): SettingsData[K] => {
  const overrides = getTestOverrides();
  // A test override supplies the value directly, so the read does not depend on
  // a declared load. Skip the audit (production never has overrides).
  if (key in overrides) return overrides[key] as SettingsData[K];
  recordSettingRead(auditKeyFor(key as string));
  return snapshot()[key];
};
