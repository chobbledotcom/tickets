// effects: pure
/**
 * The settings pages served below `/admin/settings/`.
 * One table gives each page its slug, route destination id, optional feature
 * gate, and menu label.
 */

import type { SiteFeature } from "#shared/admin-features.ts";

type SettingsSlugSpec = {
  readonly feature?: SiteFeature;
  readonly slug: string;
};

type SettingsPageSpec = SettingsSlugSpec & {
  readonly labelKey: string;
  readonly summaryKey: string;
};

/* jscpd:ignore-start -- static data, not code */
export const SETTINGS_PAGES = {
  account: {
    labelKey: "nav.sub.account",
    slug: "account",
    summaryKey: "settings.summary.account",
  },
  advanced: {
    labelKey: "nav.sub.advanced",
    slug: "advanced",
    summaryKey: "settings.summary.advanced",
  },
  appearance: {
    labelKey: "nav.sub.appearance",
    slug: "appearance",
    summaryKey: "settings.summary.appearance",
  },
  domains: {
    feature: "domains",
    labelKey: "nav.sub.domains",
    slug: "domains",
    summaryKey: "settings.summary.domains",
  },
  emails: {
    labelKey: "nav.sub.emails",
    slug: "emails",
    summaryKey: "settings.summary.emails",
  },
  embeds: {
    labelKey: "nav.sub.embeds",
    slug: "embeds",
    summaryKey: "settings.summary.embeds",
  },
  features: {
    labelKey: "nav.sub.features",
    slug: "features",
    summaryKey: "settings.summary.features",
  },
  payment: {
    labelKey: "nav.sub.payment",
    slug: "payment",
    summaryKey: "settings.summary.payment",
  },
  promoteChobbleTickets: {
    labelKey: "nav.sub.promote",
    slug: "promote-chobble-tickets",
    summaryKey: "settings.summary.promote",
  },
  terms: {
    labelKey: "nav.sub.terms",
    slug: "terms",
    summaryKey: "settings.summary.terms",
  },
  warehouse: {
    feature: "warehouse",
    labelKey: "nav.warehouse",
    slug: "warehouse",
    summaryKey: "settings.summary.warehouse",
  },
} as const satisfies Record<string, SettingsPageSpec>;
/* jscpd:ignore-end */

export type SettingsPageKey = keyof typeof SETTINGS_PAGES;

export type SettingsSubPath<Slug extends string> = `/admin/settings/${Slug}`;

type SettingsDestinationKey<Name extends string> =
  `settings${Capitalize<Name>}`;

export type SettingsPagePath<Key extends SettingsPageKey> = SettingsSubPath<
  (typeof SETTINGS_PAGES)[Key]["slug"]
>;

type SettingsOwner<Spec> = Spec extends {
  readonly page: infer Key extends SettingsPageKey;
}
  ? (typeof SETTINGS_PAGES)[Key]
  : Spec;

type SettingsDestinationEntry<Pattern extends string, Spec> =
  SettingsOwner<Spec> extends {
    readonly feature: infer Feature extends SiteFeature;
  }
    ? { readonly feature: Feature; readonly pattern: Pattern }
    : Pattern;

type SettingsDestinationsFor<
  Table extends Readonly<Record<Names, SettingsSlugSpec>>,
  Names extends string,
> = {
  readonly [Name in Names as SettingsDestinationKey<Name>]: SettingsDestinationEntry<
    SettingsSubPath<Table[Name]["slug"]>,
    Table[Name]
  >;
};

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

/** A form on a settings page inherits that page's gate. */
const settingsFeature = (
  spec: SettingsSlugSpec & { readonly page?: SettingsPageKey },
): SiteFeature | undefined => {
  const owner: SettingsSlugSpec =
    spec.page === undefined ? spec : SETTINGS_PAGES[spec.page];
  return owner.feature;
};

/** Map settings keys to their admin destination id and destination spec. */
export const settingsDestinationMap = <
  Table extends { readonly [Key in keyof Table]: SettingsSlugSpec },
  Names extends keyof Table & string,
>(
  table: Table,
  names: readonly Names[],
): SettingsDestinationsFor<Table, Names> => {
  const path = settingsSlugPath(table);
  return Object.fromEntries(
    names.map((name) => {
      const pattern = path(name);
      const feature = settingsFeature(table[name]);
      return [
        settingsDestinationId(name),
        feature === undefined ? pattern : { feature, pattern },
      ];
    }),
  ) as SettingsDestinationsFor<Table, Names>;
};

/** The view destinations declared by the flat settings pages. */
export const SETTINGS_PAGE_DESTINATIONS = settingsDestinationMap(
  SETTINGS_PAGES,
  SETTINGS_PAGE_KEYS,
);

/** The sub-route for the confirmation email template tab. */
export const EMAILS_CONFIRMATION_PATH = "/admin/settings/emails/confirmation";

/** The sub-route for the admin notification email template tab. */
export const EMAILS_ADMIN_PATH = "/admin/settings/emails/admin";

/** The sub-route for the logistics run sheet template tab. */
export const LOGISTICS_RUN_SHEET_PATH = "/admin/logistics/run-sheet";

/** The tabs rendered by the settings Emails route. */
export type SettingsEmailTab = "business" | "confirmation" | "admin";

/** All four tabs in the Emails tab strip, including Bulk email. */
export type EmailsTab = SettingsEmailTab | "bulk";

/** The two tabs on the Logistics page. */
export type LogisticsTab = "agents" | "run-sheet";
