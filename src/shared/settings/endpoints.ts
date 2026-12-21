// effects: pure
/**
 * Every settings endpoint, declared once. An entry names the address below
 * `/admin/settings/` that the endpoint answers, and the settings page that gets
 * the replies of its POST. The admin surface, the route table, the form ids,
 * and the form actions all come from this table.
 */

import {
  EMAILS_ADMIN_PATH,
  EMAILS_CONFIRMATION_PATH,
  LOGISTICS_RUN_SHEET_PATH,
  SETTINGS_PAGE_DESTINATIONS,
  type SettingsDestinationKey,
  type SettingsPageKey,
  type SettingsPagePath,
  type SettingsSubPath,
  settingsDestinationMap,
  settingsPagePath,
  settingsSlugPath,
} from "#shared/settings/pages.ts";

export const needsSettingsVersion = (action: string): boolean =>
  action.startsWith("/admin/settings") ||
  action.startsWith("/admin/features/") ||
  action === "/admin/listing-defaults" ||
  action === "/admin/privacy/orphans";

type SettingsEndpointSpec = {
  /** Set only where the page uses an id that the slug cannot give. */
  readonly formId?: string;
  readonly slug: string;
} & ({ readonly page: SettingsPageKey } | { readonly returnTo: string });

/* jscpd:ignore-start -- static data, not code */
export const SETTINGS_ENDPOINTS = {
  addressLookup: { page: "advanced", slug: "address-lookup" },
  appleWallet: { page: "advanced", slug: "apple-wallet" },
  attendeeColumnOrder: { page: "advanced", slug: "attendee-column-order" },
  bookingFee: { page: "payment", slug: "booking-fee" },
  businessEmail: { page: "emails", slug: "business-email" },
  calendarFeeds: { page: "advanced", slug: "calendar-feeds" },
  customCss: { page: "appearance", slug: "custom-css" },
  customDomain: { page: "domains", slug: "custom-domain" },
  customDomainValidate: { page: "domains", slug: "custom-domain/validate" },
  email: { page: "emails", slug: "email" },
  emailTemplatesAdmin: {
    formId: "settings-email-tpl-admin",
    returnTo: EMAILS_ADMIN_PATH,
    slug: "email-templates/admin",
  },
  emailTemplatesConfirmation: {
    formId: "settings-email-tpl-confirmation",
    returnTo: EMAILS_CONFIRMATION_PATH,
    slug: "email-templates/confirmation",
  },
  emailTest: { page: "emails", slug: "email/test" },
  embedHosts: { page: "embeds", slug: "embed-hosts" },
  externalOrder: { page: "embeds", slug: "external-order" },
  googleWallet: { page: "advanced", slug: "google-wallet" },
  headerImage: { page: "appearance", slug: "header-image" },
  headerImageDelete: { page: "appearance", slug: "header-image/delete" },
  hostSubdomain: { page: "domains", slug: "host-subdomain" },
  listingColumnOrder: { page: "advanced", slug: "listing-column-order" },
  logisticsRunSheet: {
    returnTo: LOGISTICS_RUN_SHEET_PATH,
    slug: "logistics-run-sheet",
  },
  paymentProvider: { page: "payment", slug: "payment-provider" },
  paymentProviderRecovery: {
    page: "payment",
    slug: "payment-provider-recovery",
  },
  promoteChobbleTickets: {
    page: "promoteChobbleTickets",
    slug: "promote-chobble-tickets",
  },
  resetDatabase: { page: "advanced", slug: "reset-database" },
  showPublicApi: { page: "advanced", slug: "show-public-api" },
  siteFooter: { page: "appearance", slug: "site-footer" },
  smsGateway: { page: "advanced", slug: "sms-gateway" },
  square: { page: "payment", slug: "square" },
  squareTest: { page: "payment", slug: "square/test" },
  squareWebhook: { page: "payment", slug: "square-webhook" },
  stripe: { page: "payment", slug: "stripe" },
  stripeTest: { page: "payment", slug: "stripe/test" },
  sumup: { page: "payment", slug: "sumup" },
  sumupTest: { page: "payment", slug: "sumup/test" },
  superuser: { page: "account", slug: "superuser" },
  tax: { page: "payment", slug: "tax" },
  terms: { page: "terms", slug: "terms" },
  theme: { page: "appearance", slug: "theme" },
  warehouse: { page: "warehouse", slug: "warehouse" },
} as const satisfies Record<string, SettingsEndpointSpec>;
/* jscpd:ignore-end */

type SettingsEndpoints = typeof SETTINGS_ENDPOINTS;
export type SettingsEndpointName = keyof SettingsEndpoints;

export type SettingsEndpointPath<Name extends SettingsEndpointName> =
  SettingsSubPath<SettingsEndpoints[Name]["slug"]>;

export const SETTINGS_ENDPOINT_NAMES = Object.keys(
  SETTINGS_ENDPOINTS,
) as SettingsEndpointName[];

export const settingsEndpointPath = settingsSlugPath(SETTINGS_ENDPOINTS);

/** The page path where one endpoint returns after POST. */
export const settingsEndpointReturnPath = (
  name: SettingsEndpointName,
): string => {
  const spec: SettingsEndpointSpec = SETTINGS_ENDPOINTS[name];
  return "returnTo" in spec ? spec.returnTo : settingsPagePath(spec.page);
};

/** The id of the one form that posts to an endpoint, which is also its flash
 *  target and page anchor: `email/test` gives `settings-email-test`. */
export const settingsFormId = (name: SettingsEndpointName): string => {
  const spec: SettingsEndpointSpec = SETTINGS_ENDPOINTS[name];
  return spec.formId ?? `settings-${spec.slug.replaceAll("/", "-")}`;
};

/** The `action` and `id` of the form that posts to an endpoint. */
export const settingsFormTarget = (
  name: SettingsEndpointName,
): { action: string; id: string } => ({
  action: settingsEndpointPath(name),
  id: settingsFormId(name),
});

const VIEW_PAGE_PATHS: readonly string[] = [
  ...Object.values(SETTINGS_PAGE_DESTINATIONS),
  EMAILS_ADMIN_PATH,
  EMAILS_CONFIRMATION_PATH,
];

type SettingsViewPath =
  | SettingsPagePath<SettingsPageKey>
  | typeof EMAILS_ADMIN_PATH
  | typeof EMAILS_CONFIRMATION_PATH;

type SettingsWriteEndpointName = {
  [Name in SettingsEndpointName]: SettingsEndpointPath<Name> extends SettingsViewPath
    ? never
    : Name;
}[SettingsEndpointName];

/** The POST-only admin destinations of the endpoints that share no GET page. */
type SettingsEndpointDestinations = {
  readonly [Name in SettingsWriteEndpointName as SettingsDestinationKey<Name>]: SettingsEndpointPath<Name>;
};

export const SETTINGS_ENDPOINT_DESTINATIONS = settingsDestinationMap(
  SETTINGS_ENDPOINT_NAMES.filter(
    (name) => !VIEW_PAGE_PATHS.includes(settingsEndpointPath(name)),
  ),
  settingsEndpointPath,
) as SettingsEndpointDestinations;
