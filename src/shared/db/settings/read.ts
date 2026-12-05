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
  known,
  snapGetters,
  withProperties,
} from "#db/settings/namespace.ts";
import { type SettingsData, snap } from "#db/settings/snapshot.ts";
import { parseTaxPolicy } from "#db/settings/tax-codec.ts";
import {
  type AddressLookupSetting,
  isAddressLookupSetting,
} from "#shared/address-lookup/types.ts";
import {
  type EnabledFeatures,
  parseEnabledFeatures,
} from "#shared/admin-features.ts";
import { type CamelWord, fieldName } from "#shared/column-names.ts";
import {
  type ListingDefaults,
  parseListingDefaults,
} from "#shared/listing-defaults.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import {
  type AccessorSpec,
  STRING_ACCESSORS,
  type StringAccessors,
  type StringSettingKey,
} from "#shared/settings/registry.ts";
import {
  VALUE_SETTING_DEFINITIONS,
  type ValueSettingDefinition,
} from "#shared/settings/values.ts";
import {
  type AttendeeColumnKey,
  configurableTableLayouts,
  type ListingColumnKey,
} from "#shared/tables/configurable.ts";
import type { TableLayout } from "#shared/tables/layout.ts";
import type { TaxPolicy } from "#shared/tax/types.ts";
import { appleWallet } from "#shared/wallets/apple-wallet-settings.ts";
import { googleWallet } from "#shared/wallets/google-wallet-settings.ts";
import type { EmailContent } from "#templates/email/shared.ts";
import {
  type EmailTemplateFormat,
  type EmailTemplateType,
  isPaymentProvider,
  isSuperuserChoice,
  type PaymentProviderType,
  type SuperuserChoice,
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

const stripeKeyMode = {
  get keyMode(): "test" | "live" | null {
    return keyModeOf(snap("stripe_secret_key"));
  },
};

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
    stripe: withProperties(
      snapGetters({
        hasKey: isSet("stripe_secret_key"),
        secretKey: "stripe_secret_key",
        webhookEndpointId: "stripe_webhook_endpoint_id",
        webhookSecret: "stripe_webhook_secret",
      }),
      stripeKeyMode,
    ),
    sumup: snapGetters({
      apiKey: "sumup_api_key",
      hasKey: isSet("sumup_api_key"),
      merchantCode: "sumup_merchant_code",
    }),
  },
);

const storedSettingGetters = snapGetters({
  bookingFee: "booking_fee",
  country: "country",
  currency: "currency",
  orphanPurgeRetention: "orphan_purge_retention",
  phonePrefix: "phone_prefix",
  superuserChoice: known({
    fallback: "",
    isKnown: isSuperuserChoice,
    key: "superuser_choice",
  }),
  timezone: "timezone",
});

const settingsReadBase = {
  addressLookup: snapGetters({
    apiKey: "address_lookup_api_key",
    hasKey: isSet("address_lookup_api_key"),
    provider: known({
      fallback: "none",
      isKnown: isAddressLookupSetting,
      key: "address_lookup_provider",
    }),
  }),
  appleWallet: appleWallet.createReadSettings(snap as (k: string) => string),
  get attendeeColumnLayout(): TableLayout<AttendeeColumnKey> {
    return configurableTableLayouts.attendee.parse(
      snap("attendee_column_order"),
    );
  },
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
  get features(): EnabledFeatures {
    return parseEnabledFeatures(snap(CONFIG_KEYS.ENABLED_FEATURES));
  },
  /** Read a raw value from the settings cache, or null when missing. */
  getCachedRaw: getRawCached,
  googleWallet: googleWallet.createReadSettings(snap as (k: string) => string),
  get listingColumnLayout(): TableLayout<ListingColumnKey> {
    return configurableTableLayouts.listing.parse(snap("listing_column_order"));
  },
  get listingDefaults(): ListingDefaults {
    return parseListingDefaults(snap(CONFIG_KEYS.LISTING_DEFAULTS));
  },
  smsGateway: snapGetters({
    hasPassphrase: isSet("sms_gateway_passphrase"),
    hasPassword: isSet("sms_gateway_password"),
    hasWebhookSecret: isSet("sms_gateway_webhook_secret"),
  }),
  get tax(): TaxPolicy {
    return parseTaxPolicy(snap(CONFIG_KEYS.TAX));
  },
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

export type { AddressLookupSetting, SuperuserChoice };
