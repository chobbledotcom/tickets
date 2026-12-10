// effects: pure
/**
 * The settings pages served below `/admin/settings/`.
 * One table gives each page its slug, route destination id, and menu label.
 */

/* jscpd:ignore-start -- static data, not code */
export const SETTINGS_PAGES = {
  account: { labelKey: "nav.sub.account", slug: "account" },
  addressLookup: {
    labelKey: "nav.sub.address_lookup",
    slug: "address-lookup",
  },
  advanced: { labelKey: "nav.sub.advanced", slug: "advanced" },
  appearance: { labelKey: "nav.sub.appearance", slug: "appearance" },
  businessEmail: {
    labelKey: "nav.sub.business_email",
    slug: "business-email",
  },
  calendarFeeds: {
    labelKey: "nav.sub.calendar_feeds",
    slug: "calendar-feeds",
  },
  dashboardType: {
    labelKey: "nav.sub.dashboard_type",
    slug: "dashboard-type",
  },
  domains: { labelKey: "nav.sub.domains", slug: "domains" },
  emailTemplates: {
    labelKey: "nav.sub.email_templates",
    slug: "email-templates",
  },
  embeds: { labelKey: "nav.sub.embeds", slug: "embeds" },
  features: { labelKey: "nav.sub.features", slug: "features" },
  payment: { labelKey: "nav.sub.payment", slug: "payment" },
  promoteChobbleTickets: {
    labelKey: "nav.sub.promote",
    slug: "promote-chobble-tickets",
  },
  showPublicApi: { labelKey: "nav.sub.public_api", slug: "show-public-api" },
  smsGateway: { labelKey: "nav.sub.sms_gateway", slug: "sms-gateway" },
  tableColumns: { labelKey: "nav.sub.table_columns", slug: "table-columns" },
  terms: { labelKey: "nav.sub.terms", slug: "terms" },
} as const;
/* jscpd:ignore-end */

export type SettingsPageKey = keyof typeof SETTINGS_PAGES;

export type SettingsSubPath<Slug extends string> = `/admin/settings/${Slug}`;

export type SettingsDestinationKey<Name extends string> =
  `settings${Capitalize<Name>}`;

export type SettingsPagePath<Key extends SettingsPageKey> = SettingsSubPath<
  (typeof SETTINGS_PAGES)[Key]["slug"]
>;

export const SETTINGS_PAGE_KEYS = Object.keys(
  SETTINGS_PAGES,
) as SettingsPageKey[];

/** Build a typed path lookup below `/admin/settings/` for a slugged table. */
export const settingsSlugPath =
  <Table extends { readonly [Key in keyof Table]: { readonly slug: string } }>(
    table: Table,
  ) =>
  <Key extends keyof Table & string>(
    key: Key,
  ): SettingsSubPath<Table[Key]["slug"]> =>
    `/admin/settings/${table[key].slug}`;

/** Build the camel-cased destination id for a settings key. */
export const settingsDestinationId = <Name extends string>(
  name: Name,
): SettingsDestinationKey<Name> =>
  `settings${name.charAt(0).toUpperCase()}${name.slice(1)}` as SettingsDestinationKey<Name>;

/** The URL path of one settings page. */
export const settingsPagePath = settingsSlugPath(SETTINGS_PAGES);

type SettingsPageDestinations = {
  readonly [Key in SettingsPageKey as SettingsDestinationKey<Key>]: SettingsPagePath<Key>;
};

/** Map settings keys to their admin destination id and path entries. */
export const settingsDestinationMap = <Name extends string>(
  names: readonly Name[],
  pathOf: (name: Name) => string,
): Record<string, string> =>
  Object.fromEntries(
    names.map((name) => [settingsDestinationId(name), pathOf(name)]),
  );

/** The view destinations declared by the flat settings pages. */
export const SETTINGS_PAGE_DESTINATIONS = settingsDestinationMap(
  SETTINGS_PAGE_KEYS,
  settingsPagePath,
) as SettingsPageDestinations;

/** The sub-route for the admin notification email template tab. */
export const EMAIL_TEMPLATES_ADMIN_PATH =
  "/admin/settings/email-templates/admin";

/** The sub-route for the logistics run sheet template tab. */
export const LOGISTICS_RUN_SHEET_PATH = "/admin/logistics/run-sheet";

/** The two tabs on the Email templates page. */
export type EmailTemplateTab = "confirmation" | "admin";

/** The two tabs on the Logistics page. */
export type LogisticsTab = "agents" | "run-sheet";
