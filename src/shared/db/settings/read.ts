// effects: pure
/**
 * Sync read-only settings facade over the loaded in-memory snapshot.
 *
 * Callers that only read already-loaded settings (templates, currency/date
 * formatters, pure domain helpers) import from here instead of `#db/settings.ts`
 * so they carry no database or clock effect.
 */

import { getCacheState, getRawCached } from "#db/settings/cache-state.ts";
import { keyModeOf } from "#db/settings/constants.ts";
import {
  isSet,
  parsed,
  snapGetters,
  withProperties,
} from "#db/settings/namespace.ts";
import { type SettingsData, snap } from "#db/settings/snapshot.ts";
import { parseTaxPolicy } from "#db/settings/tax-codec.ts";
import { parseEnabledFeatures } from "#shared/admin-features.ts";
import { type CamelWord, fieldName } from "#shared/column-names.ts";
import { parseListingDefaults } from "#shared/listing-defaults.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import {
  type AccessorSpec,
  type JsonSettingKey,
  STRING_ACCESSORS,
  type StringAccessors,
  type StringSettingKey,
} from "#shared/settings/registry.ts";
import {
  VALUE_SETTING_DEFINITIONS,
  type ValueSettingDefinition,
} from "#shared/settings/values.ts";
import { configurableTableLayouts } from "#shared/tables/configurable.ts";
import { appleWallet } from "#shared/wallets/apple-wallet-settings.ts";
import { googleWallet } from "#shared/wallets/google-wallet-settings.ts";
import type { EmailContent } from "#templates/email/shared.ts";
import {
  type EmailTemplateFormat,
  type EmailTemplateType,
  isPaymentProvider,
  type PaymentProviderType,
} from "#types";

/** Template type:format -> config key. */
type TemplateKeyMap = `${EmailTemplateType}:${EmailTemplateFormat}`;
export const TEMPLATE_KEYS: Record<TemplateKeyMap, StringSettingKey> = {
  "admin:html": "email_tpl_admin_html",
  "admin:subject": "email_tpl_admin_subject",
  "admin:text": "email_tpl_admin_text",
  "confirmation:html": "email_tpl_confirmation_html",
  "confirmation:subject": "email_tpl_confirmation_subject",
  "confirmation:text": "email_tpl_confirmation_text",
};

type StringGetters = {
  readonly [K in keyof StringAccessors]: SettingsData[StringAccessors[K]["key"]];
};

export type ReadableValueSetting = Exclude<
  ValueSettingDefinition,
  { access: "none" }
>;

type ValueGetters = {
  readonly [Definition in ReadableValueSetting as CamelWord<
    Definition["key"]
  >]: SettingsData[Definition["key"]];
};

export const isReadableValueSetting = (
  definition: ValueSettingDefinition,
): definition is ReadableValueSetting =>
  !("access" in definition && definition.access === "none");

const generatedGetters = snapGetters(
  Object.fromEntries([
    ...Object.entries<AccessorSpec>(STRING_ACCESSORS).map(([name, spec]) => [
      name,
      spec.key,
    ]),
    ...VALUE_SETTING_DEFINITIONS.filter(isReadableValueSetting).map(
      (definition) => [fieldName(definition.key), definition.key],
    ),
  ]),
) as StringGetters & ValueGetters;

export const paymentProviderGetters = withProperties(
  snapGetters({
    paymentProvider: "payment_provider",
    paymentProviderSetting: "payment_provider_setting",
  }),
  {
    get lastActivePaymentProvider(): PaymentProviderType | null {
      const value = snap("last_active_payment_provider");
      if (value === "") return null;
      if (isPaymentProvider(value)) return value;
      throw new Error(`Invalid last_active_payment_provider setting: ${value}`);
    },
    square: snapGetters({
      accessToken: "square_access_token",
      hasToken: isSet("square_access_token"),
      locationId: "square_location_id",
      sandbox: "square_sandbox",
      webhookSignatureKey: "square_webhook_signature_key",
    }),
    stripe: snapGetters({
      hasKey: isSet("stripe_secret_key"),
      keyMode: parsed("stripe_secret_key", keyModeOf),
      secretKey: "stripe_secret_key",
      webhookEndpointId: "stripe_webhook_endpoint_id",
      webhookSecret: "stripe_webhook_secret",
    }),
    sumup: snapGetters({
      apiKey: "sumup_api_key",
      hasKey: isSet("sumup_api_key"),
      merchantCode: "sumup_merchant_code",
    }),
  },
);

/** Every `kind: "json"` setting in SETTING_CATALOGUE must register a pure
 *  decoder here. `parsed(...)` memoizes each decoder by stored string value. */
const JSON_SETTING_PARSERS = {
  [CONFIG_KEYS.ENABLED_FEATURES]: parseEnabledFeatures,
  [CONFIG_KEYS.LISTING_DEFAULTS]: parseListingDefaults,
  [CONFIG_KEYS.TAX]: parseTaxPolicy,
} satisfies Record<JsonSettingKey, (stored: string) => unknown>;

const storedSettingGetters = snapGetters({
  attendeeColumnLayout: parsed(
    "attendee_column_order",
    configurableTableLayouts.attendee.parse,
  ),
  bookingFee: "booking_fee",
  country: "country",
  currency: "currency",
  features: parsed(
    CONFIG_KEYS.ENABLED_FEATURES,
    JSON_SETTING_PARSERS.enabled_features,
  ),
  listingColumnLayout: parsed(
    "listing_column_order",
    configurableTableLayouts.listing.parse,
  ),
  listingDefaults: parsed(
    CONFIG_KEYS.LISTING_DEFAULTS,
    JSON_SETTING_PARSERS.listing_defaults,
  ),
  orphanPurgeRetention: "orphan_purge_retention",
  phonePrefix: "phone_prefix",
  tax: parsed(CONFIG_KEYS.TAX, JSON_SETTING_PARSERS.tax),
  timezone: "timezone",
});

const settingsReadBase = {
  addressLookup: snapGetters({
    apiKey: "address_lookup_api_key",
    hasKey: isSet("address_lookup_api_key"),
    provider: "address_lookup_provider",
  }),
  appleWallet: appleWallet.createReadSettings(snap as (k: string) => string),
  email: withProperties(
    snapGetters({
      apiKey: "email_api_key",
      fromAddress: "email_from_address",
      hasApiKey: isSet("email_api_key"),
      provider: "email_provider",
    }),
    {
      template(type: EmailTemplateType, format: EmailTemplateFormat): string {
        return snap(TEMPLATE_KEYS[`${type}:${format}`]);
      },
      templateSet(type: EmailTemplateType): EmailContent {
        return {
          html: this.template(type, "html"),
          subject: this.template(type, "subject"),
          text: this.template(type, "text"),
        };
      },
    },
  ),
  /** Read a raw value from the settings cache, or null when missing. */
  getCachedRaw: getRawCached,
  googleWallet: googleWallet.createReadSettings(snap as (k: string) => string),
  smsGateway: snapGetters({
    hasPassphrase: isSet("sms_gateway_passphrase"),
    hasPassword: isSet("sms_gateway_password"),
    hasWebhookSecret: isSet("sms_gateway_webhook_secret"),
  }),
  get version(): number {
    return getCacheState().version;
  },
};

export const settingsRead = withProperties(
  withProperties(
    withProperties(settingsReadBase, storedSettingGetters),
    paymentProviderGetters,
  ),
  generatedGetters,
);

export type { AddressLookupSetting } from "#shared/address-lookup/types.ts";
export type { SuperuserChoice } from "#types";
