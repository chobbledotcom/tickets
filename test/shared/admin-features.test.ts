import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  ADMIN_FEATURES,
  enabledFeaturesWithUsage,
  featureBySlug,
  parseEnabledFeatures,
  serializeEnabledFeatures,
  setFeatureEnabled,
} from "#shared/admin-features.ts";
import { sqlText } from "#test-utils/sql-text.ts";

const DEFAULT_ENABLED_FEATURES = parseEnabledFeatures("");

/** Each feature in display order: key, slug, catalog name, and the SQL that
 * finds its saved records. A blank SQL means the feature has no records. */
/* jscpd:ignore-start -- a list of strings, not code */
const EXPECTED_FEATURES = [
  ["site", "site", "site", ""],
  [
    "attributes",
    "attributes",
    "attributes",
    "EXISTS (SELECT 1 FROM attributes AS attribute)",
  ],
  [
    "questions",
    "questions",
    "questions",
    "EXISTS (SELECT 1 FROM questions AS question) OR EXISTS (SELECT 1 FROM modifiers AS modifier WHERE modifier.trigger = 'answer')",
  ],
  [
    "modifiers",
    "modifiers",
    "modifiers",
    "EXISTS (SELECT 1 FROM modifiers AS modifier)",
  ],
  [
    "logistics",
    "logistics",
    "logistics",
    "EXISTS (SELECT 1 FROM logistics_agents AS logisticsAgent) OR EXISTS (SELECT 1 FROM listings AS listing WHERE listing.uses_logistics = 1)",
  ],
  [
    "apiKeys",
    "api-keys",
    "api_keys",
    "EXISTS (SELECT 1 FROM api_keys AS apiKey)",
  ],
  [
    "servicing",
    "servicing",
    "servicing",
    "EXISTS (SELECT 1 FROM attendees AS attendee WHERE attendee.kind = 'servicing')",
  ],
  ["money", "money", "money", ""],
  ["externalSources", "external-sources", "external_sources", ""],
  [
    "invoices",
    "invoices",
    "invoices",
    "EXISTS (SELECT 1 FROM invoices AS invoice)",
  ],
  [
    "subscriptions",
    "subscriptions",
    "subscriptions",
    "EXISTS (SELECT 1 FROM listings AS listing WHERE listing.recurring_price > 0) OR EXISTS (SELECT 1 FROM listing_attendees AS listingAttendee WHERE listingAttendee.subscription_status IN (?1, ?2, ?3, ?4, ?5, ?6))",
  ],
  [
    "categories",
    "categories",
    "categories",
    "EXISTS (SELECT 1 FROM categories AS category)",
  ],
  [
    "warehouse",
    "warehouse",
    "warehouse",
    "EXISTS (SELECT 1 FROM stock_locations AS stockLocation) OR EXISTS (SELECT 1 FROM stock_items AS stockItem)",
  ],
] as const;
/* jscpd:ignore-end */

const featureDefinition = ([
  key,
  slug,
  name,
  sql,
]: (typeof EXPECTED_FEATURES)[number]) => ({
  descriptionKey: `features.${name}.description`,
  inUseSql: sql === "" ? null : sql,
  key,
  labelKey: `features.${name}.name`,
  slug,
});

describe("admin features", () => {
  it("defines the complete feature list in display order", () => {
    expect(sqlText(ADMIN_FEATURES)).toEqual(
      EXPECTED_FEATURES.map(featureDefinition),
    );
  });

  it("defaults every feature to disabled", () => {
    expect(Object.keys(DEFAULT_ENABLED_FEATURES)).toEqual(
      EXPECTED_FEATURES.map(([key]) => key),
    );
    expect(Object.values(DEFAULT_ENABLED_FEATURES)).not.toContain(true);
  });

  it("uses the defaults when the setting has not been stored", () => {
    expect(parseEnabledFeatures("")).toEqual(DEFAULT_ENABLED_FEATURES);
  });

  it("serializes and parses the complete strict setting", () => {
    const enabled = setFeatureEnabled(
      DEFAULT_ENABLED_FEATURES,
      "apiKeys",
      true,
    );
    expect(parseEnabledFeatures(serializeEnabledFeatures(enabled))).toEqual({
      ...DEFAULT_ENABLED_FEATURES,
      apiKeys: true,
    });
  });

  it("does not mutate the previous setting when one feature changes", () => {
    const enabled = setFeatureEnabled(DEFAULT_ENABLED_FEATURES, "money", true);
    expect(enabled).not.toBe(DEFAULT_ENABLED_FEATURES);
    expect(DEFAULT_ENABLED_FEATURES.money).toBe(false);
    expect(enabled.money).toBe(true);
  });

  it("shows configured features and features with saved records", () => {
    const configured = setFeatureEnabled(
      DEFAULT_ENABLED_FEATURES,
      "money",
      true,
    );
    const usage = setFeatureEnabled(
      DEFAULT_ENABLED_FEATURES,
      "modifiers",
      true,
    );
    expect(enabledFeaturesWithUsage(configured, usage)).toEqual({
      ...DEFAULT_ENABLED_FEATURES,
      modifiers: true,
      money: true,
    });
  });

  it("rejects malformed, extra, and non-boolean settings", () => {
    const invalidValues = [
      "not json",
      JSON.stringify({ ...DEFAULT_ENABLED_FEATURES, money: "true" }),
      JSON.stringify({ ...DEFAULT_ENABLED_FEATURES, unknown: false }),
    ];
    for (const value of invalidValues) {
      expect(() => parseEnabledFeatures(value), value).toThrow();
    }
  });

  it("reads a feature the stored setting lacks as off", () => {
    expect(parseEnabledFeatures(JSON.stringify({ money: true }))).toEqual({
      ...DEFAULT_ENABLED_FEATURES,
      money: true,
    });
  });

  it("identifies an invalid setting without retaining its value", () => {
    let thrown: unknown;
    try {
      parseEnabledFeatures(
        JSON.stringify({ ...DEFAULT_ENABLED_FEATURES, money: "true" }),
      );
    } catch (error) {
      thrown = error;
    }
    const error = thrown as Error;
    expect(error.message).toBe(
      "Invalid stored JSON in settings.enabled_features: Stored value does not match its schema",
    );
    // The error carries no cause, so the stored value does not travel with it.
    expect(error.cause).toBe(undefined);
  });

  it("names the setting when serialization rejects invalid features", () => {
    expect(() =>
      serializeEnabledFeatures(JSON.parse('{"money":"yes"}')),
    ).toThrow(/^Invalid value for stored JSON in settings\.enabled_features$/);
  });

  it("finds a feature by slug and returns null for an unknown slug", () => {
    expect(featureBySlug("site")?.key).toBe("site");
    expect(featureBySlug("unknown")).toBeNull();
  });
});
