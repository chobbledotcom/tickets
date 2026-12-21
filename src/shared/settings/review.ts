// effects: pure
import { hmacHashSync } from "#crypto/hashing.ts";
import type { FormParams } from "#shared/form-data.ts";
import {
  type SettingsEndpointName,
  settingsEndpointPath,
} from "#shared/settings/endpoints.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";

/* jscpd:ignore-start -- static data, not code */
const FORM_KEYS = {
  addressLookup: [
    CONFIG_KEYS.ADDRESS_LOOKUP_PROVIDER,
    CONFIG_KEYS.ADDRESS_LOOKUP_API_KEY,
  ],
  appleWallet: [
    CONFIG_KEYS.APPLE_WALLET_PASS_TYPE_ID,
    CONFIG_KEYS.APPLE_WALLET_TEAM_ID,
    CONFIG_KEYS.APPLE_WALLET_SIGNING_CERT,
    CONFIG_KEYS.APPLE_WALLET_SIGNING_KEY,
    CONFIG_KEYS.APPLE_WALLET_WWDR_CERT,
  ],
  attendeeColumnOrder: [CONFIG_KEYS.ATTENDEE_COLUMN_ORDER],
  bookingFee: [CONFIG_KEYS.BOOKING_FEE],
  businessEmail: [CONFIG_KEYS.BUSINESS_EMAIL],
  calendarFeeds: [
    CONFIG_KEYS.CALENDAR_FEEDS_ENABLED,
    CONFIG_KEYS.CALENDAR_FEEDS_GROUP_BY,
  ],
  customCss: [CONFIG_KEYS.CUSTOM_CSS],
  embedHosts: [CONFIG_KEYS.EMBED_HOSTS],
  externalOrder: [CONFIG_KEYS.EXTERNAL_ORDER_ENABLED],
  googleWallet: [
    CONFIG_KEYS.GOOGLE_WALLET_ISSUER_ID,
    CONFIG_KEYS.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL,
    CONFIG_KEYS.GOOGLE_WALLET_SERVICE_ACCOUNT_KEY,
  ],
  listingColumnOrder: [CONFIG_KEYS.LISTING_COLUMN_ORDER],
  showPublicApi: [CONFIG_KEYS.SHOW_PUBLIC_API],
  siteFooter: [CONFIG_KEYS.SITE_FOOTER],
  terms: [CONFIG_KEYS.TERMS_AND_CONDITIONS],
  theme: [CONFIG_KEYS.THEME, CONFIG_KEYS.UNDERLINE_LINKS],
  warehouse: [CONFIG_KEYS.WAREHOUSE_RESERVED_READY],
} as const satisfies Partial<Record<SettingsEndpointName, readonly string[]>>;

export const SETTING_GROUPS = {
  ...FORM_KEYS,
  credit: [
    CONFIG_KEYS.CHOBBLE_CREDIT_ON_SITE,
    CONFIG_KEYS.CHOBBLE_CREDIT_IN_EMAILS,
  ],
  domain: [
    CONFIG_KEYS.CUSTOM_DOMAIN,
    CONFIG_KEYS.BUNNY_SUBDOMAIN,
    CONFIG_KEYS.PAYMENT_PROVIDER,
  ],
  email: [
    CONFIG_KEYS.EMAIL_PROVIDER,
    CONFIG_KEYS.EMAIL_API_KEY,
    CONFIG_KEYS.EMAIL_FROM_ADDRESS,
  ],
  orphans: [CONFIG_KEYS.ORPHAN_PURGE_RETENTION, CONFIG_KEYS.AUTO_PURGE_ORPHANS],
  payment: [
    CONFIG_KEYS.PAYMENT_PROVIDER,
    CONFIG_KEYS.LAST_ACTIVE_PAYMENT_PROVIDER,
    CONFIG_KEYS.SQUARE_ACCESS_TOKEN,
    CONFIG_KEYS.SQUARE_LOCATION_ID,
    CONFIG_KEYS.SQUARE_SANDBOX,
    CONFIG_KEYS.STRIPE_SECRET_KEY,
    CONFIG_KEYS.SUMUP_API_KEY,
    CONFIG_KEYS.SUMUP_MERCHANT_CODE,
    CONFIG_KEYS.CUSTOM_DOMAIN,
    CONFIG_KEYS.BUNNY_SUBDOMAIN,
  ],
  smsGateway: [
    CONFIG_KEYS.SMS_GATEWAY_BASE_URL,
    CONFIG_KEYS.SMS_GATEWAY_USERNAME,
    CONFIG_KEYS.SMS_GATEWAY_PASSWORD,
    CONFIG_KEYS.SMS_GATEWAY_PASSPHRASE,
    CONFIG_KEYS.SMS_GATEWAY_WEBHOOK_SECRET,
  ],
} as const;

/* jscpd:ignore-end */

type Group = keyof typeof SETTING_GROUPS;

const formNames = Object.keys(FORM_KEYS) as (keyof typeof FORM_KEYS)[];
const actions = (group: Group, ...names: SettingsEndpointName[]) =>
  names.map((name) => [settingsEndpointPath(name), group] as const);

export const groupForAction: ReadonlyMap<string, Group> = new Map([
  ...formNames.map((name) => [settingsEndpointPath(name), name] as const),
  ...actions("credit", "promoteChobbleTickets"),
  ...actions("domain", "customDomain", "customDomainValidate", "hostSubdomain"),
  ...actions(
    "payment",
    "paymentProvider",
    "paymentProviderRecovery",
    "square",
    "stripe",
    "sumup",
  ),
  ...actions("email", "email"),
  ...actions("smsGateway", "smsGateway"),
  ["/admin/privacy/orphans", "orphans"],
]);

export type SettingsReview = {
  original: string | null;
  version: number | null;
};

export const reviewedSettings = (form: FormParams): SettingsReview => ({
  original: form.get("settingsOriginal"),
  version: form.getOptionalInt("settingsVersion"),
});

/** Compare only this form's stored values. No credential leaves the server. */
export const groupMark = (
  group: Group,
  version: number,
  values: ReadonlyMap<string, string>,
): string => {
  const fields = SETTING_GROUPS[group].map((key) => values.get(key));
  return hmacHashSync(JSON.stringify(["settings", group, version, fields]));
};

export const reviewMatches = (
  group: Group,
  { original, version }: SettingsReview,
  current: { version: number; values: ReadonlyMap<string, string> },
): boolean =>
  version !== null &&
  (version === current.version ||
    (version < current.version &&
      original !== null &&
      original === groupMark(group, version, current.values)));
