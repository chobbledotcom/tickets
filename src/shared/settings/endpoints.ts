// effects: pure
/**
 * Every settings endpoint, declared once. An entry names the address below
 * `/admin/settings/` that the endpoint answers, and the theme page that shows
 * its form and gets the replies of its POST. The admin surface, the route
 * table, the form ids, and the form actions all come from this table.
 */

import type { SettingsGroupKey } from "#shared/admin-surface/settings-groups.ts";

type SettingsEndpointSpec = {
  readonly theme: SettingsGroupKey;
  readonly slug: string;
  /** Set only where the page uses an id that the slug cannot give. */
  readonly formId?: string;
};

/* jscpd:ignore-start -- static data, not code */
export const SETTINGS_ENDPOINTS = {
  addressLookup: { slug: "address-lookup", theme: "money" },
  appleWallet: { slug: "apple-wallet", theme: "messages" },
  attendeeColumnOrder: { slug: "attendee-column-order", theme: "admin" },
  bookingFee: { slug: "booking-fee", theme: "money" },
  businessEmail: { slug: "business-email", theme: "messages" },
  calendarFeeds: { slug: "calendar-feeds", theme: "admin" },
  customCss: { slug: "custom-css", theme: "look" },
  customDomain: { slug: "custom-domain", theme: "address" },
  customDomainValidate: { slug: "custom-domain/validate", theme: "address" },
  dashboardType: { slug: "dashboard-type", theme: "admin" },
  email: { slug: "email", theme: "messages" },
  emailTemplatesAdmin: {
    formId: "settings-email-tpl-admin",
    slug: "email-templates/admin",
    theme: "messages",
  },
  emailTemplatesConfirmation: {
    formId: "settings-email-tpl-confirmation",
    slug: "email-templates/confirmation",
    theme: "messages",
  },
  emailTest: { slug: "email/test", theme: "messages" },
  embedHosts: { slug: "embed-hosts", theme: "address" },
  externalOrder: { slug: "external-order", theme: "address" },
  googleWallet: { slug: "google-wallet", theme: "messages" },
  headerImage: { slug: "header-image", theme: "look" },
  headerImageDelete: { slug: "header-image/delete", theme: "look" },
  hostSubdomain: { slug: "host-subdomain", theme: "address" },
  listingColumnOrder: { slug: "listing-column-order", theme: "admin" },
  logisticsRunSheet: { slug: "logistics-run-sheet", theme: "bookings" },
  paymentProvider: { slug: "payment-provider", theme: "money" },
  paymentProviderRecovery: {
    slug: "payment-provider-recovery",
    theme: "money",
  },
  promoteChobbleTickets: { slug: "promote-chobble-tickets", theme: "look" },
  resetDatabase: { slug: "reset-database", theme: "care" },
  showPublicApi: { slug: "show-public-api", theme: "address" },
  siteFooter: { slug: "site-footer", theme: "look" },
  smsGateway: { slug: "sms-gateway", theme: "messages" },
  square: { slug: "square", theme: "money" },
  squareTest: { slug: "square/test", theme: "money" },
  squareWebhook: { slug: "square-webhook", theme: "money" },
  stripe: { slug: "stripe", theme: "money" },
  stripeTest: { slug: "stripe/test", theme: "money" },
  sumup: { slug: "sumup", theme: "money" },
  sumupTest: { slug: "sumup/test", theme: "money" },
  superuser: { slug: "superuser", theme: "care" },
  tax: { slug: "tax", theme: "money" },
  terms: { slug: "terms", theme: "money" },
  theme: { slug: "theme", theme: "look" },
} as const satisfies Record<string, SettingsEndpointSpec>;
/* jscpd:ignore-end */

type SettingsEndpoints = typeof SETTINGS_ENDPOINTS;
export type SettingsEndpointName = keyof SettingsEndpoints;

export type SettingsEndpointPath<Name extends SettingsEndpointName> =
  `/admin/settings/${SettingsEndpoints[Name]["slug"]}`;

export const SETTINGS_ENDPOINT_NAMES = Object.keys(
  SETTINGS_ENDPOINTS,
) as SettingsEndpointName[];

export const settingsEndpointPath = <Name extends SettingsEndpointName>(
  name: Name,
): SettingsEndpointPath<Name> =>
  `/admin/settings/${SETTINGS_ENDPOINTS[name].slug}`;

/** The id of the one form that posts to an endpoint, which is also its flash
 *  target and page anchor: `email/test` gives `settings-email-test`. */
export const settingsFormId = (name: SettingsEndpointName): string => {
  const spec: SettingsEndpointSpec = SETTINGS_ENDPOINTS[name];
  return spec.formId ?? `settings-${spec.slug.replaceAll("/", "-")}`;
};

/** The theme page that holds one form, or null for a form id that no endpoint
 *  owns. */
export const settingsFormThemeOrNull = (
  formId: string,
): SettingsGroupKey | null => {
  const name = SETTINGS_ENDPOINT_NAMES.find(
    (candidate) => settingsFormId(candidate) === formId,
  );
  return name === undefined ? null : SETTINGS_ENDPOINTS[name].theme;
};

/** The `action` and `id` of the form that posts to an endpoint. */
export const settingsFormTarget = (
  name: SettingsEndpointName,
): { action: string; id: string } => ({
  action: settingsEndpointPath(name),
  id: settingsFormId(name),
});

/** The admin destinations of the endpoints: `email` is `settingsEmail`. */
type SettingsEndpointDestinations = {
  readonly [Name in SettingsEndpointName as `settings${Capitalize<Name>}`]: SettingsEndpointPath<Name>;
};

const destinationEntry = (name: SettingsEndpointName): [string, string] => [
  `settings${name.charAt(0).toUpperCase()}${name.slice(1)}`,
  settingsEndpointPath(name),
];

export const SETTINGS_ENDPOINT_DESTINATIONS = Object.fromEntries(
  SETTINGS_ENDPOINT_NAMES.map(destinationEntry),
) as SettingsEndpointDestinations;
