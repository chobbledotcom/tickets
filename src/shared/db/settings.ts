/**
 * Settings — sync reads, async writes.
 *
 * `settings.loadKeys(keys)` must run before a request reads anything. After
 * that every setting is a plain sync property, so a read needs no await.
 */

import {
  generatedUpdaters,
  rawUpdate,
  timestampUpdate,
} from "#db/settings/accessors.ts";
import { ALL_SETTINGS_KEYS, SNAPSHOT_KEYS } from "#db/settings/apply.ts";
import {
  bumpSettingsVersion,
  getCurrentSettingsVersion,
  prefetchVersion,
} from "#db/settings/cache.ts";
import { withCurrentTask } from "#db/settings/current-task.ts";
import { invalidateCache, loadKeys } from "#db/settings/load.ts";
import { withProperties } from "#db/settings/namespace.ts";
import { updateUserPassword } from "#db/settings/password.ts";
import { paymentProviderUpdaters } from "#db/settings/payment-provider.ts";
import {
  encryptedUpdate,
  plaintextUpdate,
  writeEncrypted,
  writeOrDelete,
  writeRaw,
  writeRawBatch,
} from "#db/settings/raw-writes.ts";
import { settingsRead, TEMPLATE_KEYS } from "#db/settings/read.ts";
import {
  clearSetupCompleteCache,
  completeSetup,
  isSetupComplete,
  SetupAlreadyCompleteError,
} from "#db/settings/setup.ts";
import {
  clearTestOverrides,
  getTestOverrides,
  type SettingsData,
  setSnapshotField,
} from "#db/settings/snapshot.ts";
import { updateTaxPolicy } from "#db/settings/tax.ts";
import { cssUsesBunnyFonts } from "#routes/public/bunny-fonts.ts";
import type { AddressLookupSetting } from "#shared/address-lookup/types.ts";
import {
  type ListingDefaults,
  serializeListingDefaults,
} from "#shared/listing-defaults.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { appleWallet } from "#shared/wallets/apple-wallet-settings.ts";
import { googleWallet } from "#shared/wallets/google-wallet-settings.ts";
import type {
  EmailTemplateFormat,
  EmailTemplateType,
  SuperuserChoice,
} from "#types";

export type { SettingsData };
export {
  ALL_SETTINGS_KEYS,
  bumpSettingsVersion,
  CONFIG_KEYS,
  getCurrentSettingsVersion,
  SetupAlreadyCompleteError,
  SNAPSHOT_KEYS,
};

const settingsIo = {
  /** Remove specific test override keys (falls back to data). */
  clearTestOverride(...keys: (keyof SettingsData)[]): void {
    const current = getTestOverrides();
    for (const key of keys) {
      delete current[key];
    }
  },

  /** Clear all test overrides. */
  clearTestOverrides,
  invalidateCache,
  // --- Core ---
  loadKeys,
  /** Begin the per-request settings-version probe as early as possible. */
  prefetchVersion,
  /** Set test overrides (survive invalidateCache, cleared by clearTestOverrides). */
  setForTest(overrides: Partial<SettingsData>): void {
    const current = getTestOverrides();
    for (const [k, v] of Object.entries(overrides)) {
      current[k] = v;
    }
  },

  /** Write a raw value to the DB (low-level, prefer update.*). */
  setRaw: writeRaw,

  // --- Setup & auth ---
  setup: {
    clearCache: clearSetupCompleteCache,
    complete: completeSetup,
    isComplete: isSetupComplete,
  },

  // -----------------------------------------------------------------------
  // Async writes — settings.update.*
  // -----------------------------------------------------------------------
  update: {
    ...generatedUpdaters,
    ...paymentProviderUpdaters,
    // --- Address lookup writes ---
    addressLookup: {
      apiKey: encryptedUpdate(CONFIG_KEYS.ADDRESS_LOOKUP_API_KEY),
      provider: plaintextUpdate(CONFIG_KEYS.ADDRESS_LOOKUP_PROVIDER) as (
        v: AddressLookupSetting,
      ) => Promise<void>,
    },
    // --- Apple Wallet writes ---
    appleWallet: appleWallet.createUpdateSettings(encryptedUpdate),
    bookingFee: async (v: string): Promise<void> => {
      await writeOrDelete(CONFIG_KEYS.BOOKING_FEE, v);
      setSnapshotField("booking_fee", v || "0");
    },
    /** Save the stylesheet and the fonts flag it derives in one batch. */
    customCss: async (v: string): Promise<void> => {
      const bunnyFonts = cssUsesBunnyFonts(v);
      await writeRawBatch([
        [CONFIG_KEYS.CUSTOM_CSS, v],
        [CONFIG_KEYS.CUSTOM_CSS_BUNNY_FONTS, bunnyFonts ? "true" : "false"],
      ]);
      setSnapshotField(CONFIG_KEYS.CUSTOM_CSS, v);
      setSnapshotField(CONFIG_KEYS.CUSTOM_CSS_BUNNY_FONTS, bunnyFonts);
    },
    customDomainLastValidated: timestampUpdate(
      CONFIG_KEYS.CUSTOM_DOMAIN_LAST_VALIDATED,
    ),

    // --- Email writes ---
    email: {
      apiKey: encryptedUpdate(CONFIG_KEYS.EMAIL_API_KEY),
      fromAddress: encryptedUpdate(CONFIG_KEYS.EMAIL_FROM_ADDRESS),
      provider: plaintextUpdate(CONFIG_KEYS.EMAIL_PROVIDER),
      template: async (
        type: EmailTemplateType,
        format: EmailTemplateFormat,
        content: string,
      ): Promise<void> => {
        const key = TEMPLATE_KEYS[`${type}:${format}`];
        await writeEncrypted(key, content);
        setSnapshotField(key, content);
      },
    },
    // --- Google Wallet writes ---
    googleWallet: googleWallet.createUpdateSettings(encryptedUpdate),
    listingDefaults: async (v: ListingDefaults): Promise<void> => {
      const json = serializeListingDefaults(v);
      await writeEncrypted(CONFIG_KEYS.LISTING_DEFAULTS, json);
      setSnapshotField(CONFIG_KEYS.LISTING_DEFAULTS, json);
    },
    orphanPurgeRetention: rawUpdate(CONFIG_KEYS.ORPHAN_PURGE_RETENTION),
    promoteChobbleTickets: async ({
      chobbleCreditInEmails,
      chobbleCreditOnSite,
    }: {
      chobbleCreditInEmails: boolean;
      chobbleCreditOnSite: boolean;
    }): Promise<void> => {
      const choices = [
        [CONFIG_KEYS.CHOBBLE_CREDIT_IN_EMAILS, chobbleCreditInEmails],
        [CONFIG_KEYS.CHOBBLE_CREDIT_ON_SITE, chobbleCreditOnSite],
      ] as const;
      await writeRawBatch(choices.map(([key, value]) => [key, String(value)]));
      for (const [key, value] of choices) setSnapshotField(key, value);
    },
    superuserChoice: plaintextUpdate(CONFIG_KEYS.SUPERUSER_CHOICE) as (
      v: SuperuserChoice,
    ) => Promise<void>,
    supportFormLastSubmitted: timestampUpdate(
      CONFIG_KEYS.SUPPORT_FORM_LAST_SUBMITTED,
    ),
    tax: updateTaxPolicy,
  },
  updateUserPassword,
  withCurrentTask,
};

/** Full settings namespace: sync reads from `settingsRead` plus async DB writes. */
export const settings = withProperties(
  withProperties({}, settingsRead),
  settingsIo,
);
