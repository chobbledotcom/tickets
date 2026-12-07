// effects: pure
/**
 * Every settings endpoint, declared once. An entry names the address below
 * `/admin/settings/` that the endpoint answers, and the settings page that
 * shows its form and gets its replies. The admin surface, the route table,
 * the form ids, and the form actions all come from this table.
 */

/** The settings page that shows a form and gets the replies of its POST. */
export type SettingsPage = "main" | "advanced";

type SettingsEndpointSpec = {
  readonly page: SettingsPage;
  readonly slug: string;
  /** Set only where the page uses an id that the slug cannot give. */
  readonly formId?: string;
};

/* jscpd:ignore-start -- static data, not code */
export const SETTINGS_ENDPOINTS = {
  addressLookup: { page: "advanced", slug: "address-lookup" },
  appleWallet: { page: "advanced", slug: "apple-wallet" },
  attendeeColumnOrder: { page: "advanced", slug: "attendee-column-order" },
  bookingFee: { page: "main", slug: "booking-fee" },
  businessEmail: { page: "main", slug: "business-email" },
  calendarFeeds: { page: "main", slug: "calendar-feeds" },
  customCss: { page: "advanced", slug: "custom-css" },
  customDomain: { page: "advanced", slug: "custom-domain" },
  customDomainValidate: { page: "advanced", slug: "custom-domain/validate" },
  dashboardType: { page: "main", slug: "dashboard-type" },
  email: { page: "advanced", slug: "email" },
  emailTemplatesAdmin: {
    formId: "settings-email-tpl-admin",
    page: "advanced",
    slug: "email-templates/admin",
  },
  emailTemplatesConfirmation: {
    formId: "settings-email-tpl-confirmation",
    page: "advanced",
    slug: "email-templates/confirmation",
  },
  emailTest: { page: "advanced", slug: "email/test" },
  embedHosts: { page: "main", slug: "embed-hosts" },
  externalOrder: { page: "advanced", slug: "external-order" },
  googleWallet: { page: "advanced", slug: "google-wallet" },
  headerImage: { page: "main", slug: "header-image" },
  headerImageDelete: { page: "main", slug: "header-image/delete" },
  hostSubdomain: { page: "advanced", slug: "host-subdomain" },
  listingColumnOrder: { page: "advanced", slug: "listing-column-order" },
  listingMode: { page: "advanced", slug: "listing-mode" },
  logisticsRunSheet: { page: "advanced", slug: "logistics-run-sheet" },
  paymentProvider: { page: "main", slug: "payment-provider" },
  paymentProviderRecovery: { page: "main", slug: "payment-provider-recovery" },
  promoteChobbleTickets: { page: "main", slug: "promote-chobble-tickets" },
  publicListingsMode: { page: "main", slug: "public-listings-mode" },
  resetDatabase: { page: "advanced", slug: "reset-database" },
  showPublicApi: { page: "advanced", slug: "show-public-api" },
  siteFooter: { page: "main", slug: "site-footer" },
  smsGateway: { page: "advanced", slug: "sms-gateway" },
  square: { page: "main", slug: "square" },
  squareTest: { page: "main", slug: "square/test" },
  squareWebhook: { page: "main", slug: "square-webhook" },
  stripe: { page: "main", slug: "stripe" },
  stripeTest: { page: "main", slug: "stripe/test" },
  sumup: { page: "main", slug: "sumup" },
  sumupTest: { page: "main", slug: "sumup/test" },
  superuser: { page: "main", slug: "superuser" },
  tax: { page: "main", slug: "tax" },
  terms: { page: "main", slug: "terms" },
  theme: { page: "main", slug: "theme" },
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
