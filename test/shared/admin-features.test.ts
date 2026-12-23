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

const DEFAULT_ENABLED_FEATURES = parseEnabledFeatures("");

/** Each feature in display order: key, slug and catalog name. */
/* jscpd:ignore-start -- a list of strings, not code */
const EXPECTED_FEATURES = [
  ["site", "site", "site"],
  ["attributes", "attributes", "attributes"],
  ["questions", "questions", "questions"],
  ["modifiers", "modifiers", "modifiers"],
  ["logistics", "logistics", "logistics"],
  ["apiKeys", "api-keys", "api_keys"],
  ["servicing", "servicing", "servicing"],
  ["money", "money", "money"],
  ["externalSources", "external-sources", "external_sources"],
  ["invoices", "invoices", "invoices"],
  ["subscriptions", "subscriptions", "subscriptions"],
  ["categories", "categories", "categories"],
  ["warehouse", "warehouse", "warehouse"],
] as const;
/* jscpd:ignore-end */

const featureDefinition = ([
  key,
  slug,
  name,
]: (typeof EXPECTED_FEATURES)[number]) => ({
  descriptionKey: `features.${name}.description`,
  key,
  labelKey: `features.${name}.name`,
  slug,
});

describe("admin features", () => {
  it("defines the complete feature list in display order", () => {
    const listed = ADMIN_FEATURES.map(
      ({ descriptionKey, key, labelKey, slug }) => ({
        descriptionKey,
        key,
        labelKey,
        slug,
      }),
    );
    expect(listed).toEqual(EXPECTED_FEATURES.map(featureDefinition));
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
