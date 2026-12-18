// effects: pure
import * as v from "valibot";
import { sql, sqlList } from "#db/sql.ts";
import { LIVE_STATUSES } from "#payment/subscription-machine-spec.ts";
import { defineStoredJson } from "#shared/validation/stored-json.ts";

/**
 * The admin features operators can choose to show. This one registry drives the
 * stored JSON shape, settings table, detail routes, copy, usage checks, and nav
 * visibility. Adding a feature means adding one complete entry here.
 */
/* jscpd:ignore-start -- a list of strings, not code */
export const ADMIN_FEATURES = [
  {
    descriptionKey: "features.site.description",
    inUseSql: null,
    key: "site",
    labelKey: "features.site.name",
    slug: "site",
  },
  {
    descriptionKey: "features.attributes.description",
    inUseSql: sql`EXISTS (SELECT 1 FROM attributes AS attribute)`,
    key: "attributes",
    labelKey: "features.attributes.name",
    slug: "attributes",
  },
  {
    descriptionKey: "features.questions.description",
    inUseSql: sql`EXISTS (SELECT 1 FROM questions AS question)`,
    key: "questions",
    labelKey: "features.questions.name",
    slug: "questions",
  },
  {
    descriptionKey: "features.modifiers.description",
    inUseSql: sql`EXISTS (SELECT 1 FROM modifiers AS modifier)`,
    key: "modifiers",
    labelKey: "features.modifiers.name",
    slug: "modifiers",
  },
  {
    descriptionKey: "features.logistics.description",
    inUseSql: sql`EXISTS (SELECT 1 FROM logistics_agents AS logisticsAgent) OR EXISTS (SELECT 1 FROM listings AS listing WHERE listing.uses_logistics = 1)`,
    key: "logistics",
    labelKey: "features.logistics.name",
    slug: "logistics",
  },
  {
    descriptionKey: "features.api_keys.description",
    inUseSql: sql`EXISTS (SELECT 1 FROM api_keys AS apiKey)`,
    key: "apiKeys",
    labelKey: "features.api_keys.name",
    slug: "api-keys",
  },
  {
    descriptionKey: "features.servicing.description",
    inUseSql: sql`EXISTS (SELECT 1 FROM attendees AS attendee WHERE attendee.kind = 'servicing')`,
    key: "servicing",
    labelKey: "features.servicing.name",
    slug: "servicing",
  },
  {
    descriptionKey: "features.money.description",
    inUseSql: null,
    key: "money",
    labelKey: "features.money.name",
    slug: "money",
  },
  {
    descriptionKey: "features.external_sources.description",
    inUseSql: null,
    key: "externalSources",
    labelKey: "features.external_sources.name",
    slug: "external-sources",
  },
  {
    descriptionKey: "features.invoices.description",
    inUseSql: sql`EXISTS (SELECT 1 FROM invoices AS invoice)`,
    key: "invoices",
    labelKey: "features.invoices.name",
    slug: "invoices",
  },
  {
    descriptionKey: "features.subscriptions.description",
    inUseSql: sql`EXISTS (SELECT 1 FROM listings AS listing WHERE listing.recurring_price > 0) OR EXISTS (SELECT 1 FROM listing_attendees AS listingAttendee WHERE listingAttendee.subscription_status IN (${sqlList(LIVE_STATUSES)}))`,
    key: "subscriptions",
    labelKey: "features.subscriptions.name",
    slug: "subscriptions",
  },
  {
    descriptionKey: "features.categories.description",
    inUseSql: sql`EXISTS (SELECT 1 FROM categories AS category)`,
    key: "categories",
    labelKey: "features.categories.name",
    slug: "categories",
  },
  {
    descriptionKey: "features.warehouse.description",
    inUseSql: sql`EXISTS (SELECT 1 FROM stock_locations AS stockLocation) OR EXISTS (SELECT 1 FROM stock_items AS stockItem)`,
    key: "warehouse",
    labelKey: "features.warehouse.name",
    slug: "warehouse",
  },
] as const;
/* jscpd:ignore-end */

export type AdminFeatureDefinition = (typeof ADMIN_FEATURES)[number];
export type AdminFeatureKey = AdminFeatureDefinition["key"];
export type EnabledFeatures = { [Key in AdminFeatureKey]: boolean };

/** Host-level capabilities enabled by deployment config rather than site settings. */
type HostCapability = "builder" | "domains" | "storage" | "support";

/** Every switch a route, nav entry, tab, or field can require. */
export type SiteFeature = AdminFeatureKey | HostCapability;

/** Live on/off state of every admin feature and host capability. */
export type SiteFeatures = Readonly<Record<SiteFeature, boolean>>;

export const hasRequiredFeatures = (
  required: readonly SiteFeature[] | undefined,
  active: SiteFeatures,
): boolean =>
  required === undefined || required.every((feature) => active[feature]);

/** The first required feature that is off, or null when every one is on. */
export const firstDisabledFeature = (
  required: readonly SiteFeature[] | undefined,
  active: SiteFeatures,
): SiteFeature | null => required?.find((feature) => !active[feature]) ?? null;

type AdminFeaturesByKey = {
  [Feature in AdminFeatureDefinition as Feature["key"]]: Feature;
};

/** Each feature, by its key. */
export const ADMIN_FEATURES_BY_KEY = Object.fromEntries(
  ADMIN_FEATURES.map((feature) => [feature.key, feature]),
) as AdminFeaturesByKey;

/** Whether a site feature key is an operator-toggleable admin feature. */
export const isAdminFeatureKey = (
  feature: SiteFeature,
): feature is AdminFeatureKey => feature in ADMIN_FEATURES_BY_KEY;

const FEATURE_KEYS = ADMIN_FEATURES.map(
  (feature) => feature.key,
) as AdminFeatureKey[];

const EnabledFeaturesSchema = v.record(v.picklist(FEATURE_KEYS), v.boolean());
const enabledFeaturesJson = defineStoredJson(EnabledFeaturesSchema);

const DEFAULT_ENABLED_FEATURES = Object.freeze(
  Object.fromEntries(FEATURE_KEYS.map((key) => [key, false])),
) as EnabledFeatures;

/** Parse the plain JSON setting. An absent row is the expected all-hidden
 * default. A key the stored JSON lacks reads as off, so a new feature needs no
 * migration. An unknown or non-boolean key is malformed and throws. */
export const parseEnabledFeatures = (value: string): EnabledFeatures => {
  if (value === "") return DEFAULT_ENABLED_FEATURES;
  const stored = enabledFeaturesJson.read(
    value,
    "settings.enabled_features",
  ) as Partial<EnabledFeatures>;
  return { ...DEFAULT_ENABLED_FEATURES, ...stored };
};

/* jscpd:ignore-start -- one-line codec write delegation coincidence */
export const serializeEnabledFeatures = (features: EnabledFeatures): string =>
  enabledFeaturesJson.write(features, "settings.enabled_features");
/* jscpd:ignore-end */

export const setFeatureEnabled = (
  features: EnabledFeatures,
  key: AdminFeatureKey,
  enabled: boolean,
): EnabledFeatures => ({ ...features, [key]: enabled });

/** Features with saved records remain shown even if their stored preference is
 * false. Money's usage value is always false, so it remains freely toggleable. */
export const enabledFeaturesWithUsage = (
  configured: EnabledFeatures,
  usage: EnabledFeatures,
): EnabledFeatures =>
  Object.fromEntries(
    ADMIN_FEATURES.map(({ key }) => [key, configured[key] || usage[key]]),
  ) as EnabledFeatures;

export const featureBySlug = (slug: string): AdminFeatureDefinition | null =>
  ADMIN_FEATURES.find((feature) => feature.slug === slug) ?? null;
