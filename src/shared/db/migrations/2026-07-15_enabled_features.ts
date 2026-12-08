import * as v from "valibot";
import { sql } from "#db/sql.ts";
import {
  ADMIN_FEATURES,
  type EnabledFeatures,
  parseEnabledFeatures,
  serializeEnabledFeatures,
} from "#shared/admin-features.ts";
import { CONFIG_KEYS } from "#shared/settings/keys.ts";
import { schemaMigration } from "./define.ts";
import { FIRST_FEATURE_TRIGGER_NAMES } from "./schema/admin-feature-triggers.ts";

const StoredBooleanSchema = v.union([v.literal(0), v.literal(1)]);
const ExistingFeatureUsageSchema = v.object({
  apiKeys: StoredBooleanSchema,
  attributes: StoredBooleanSchema,
  configured: v.string(),
  logistics: StoredBooleanSchema,
  modifiers: StoredBooleanSchema,
  questions: StoredBooleanSchema,
  servicing: StoredBooleanSchema,
  site: StoredBooleanSchema,
});

/** A stored feature setting from any release. A feature added since the row
 *  was written has no stored value, so it reads as off. The strict reader
 *  refuses such a row, and this migration can run after a later release. */
const StoredFeatureFlagsSchema = v.record(
  v.picklist(ADMIN_FEATURES.map((feature) => feature.key)),
  v.boolean(),
);

const configuredFeatures = (stored: string): EnabledFeatures => ({
  ...parseEnabledFeatures(""),
  ...(stored === ""
    ? {}
    : v.parse(StoredFeatureFlagsSchema, JSON.parse(stored))),
});

const asBoolean = (value: 0 | 1): boolean => value === 1;

export default schemaMigration(
  "2026-07-15_enabled_features",
  "Move admin feature visibility into one plain enabled-features setting and keep it in step with saved feature data.",
  { triggers: FIRST_FEATURE_TRIGGER_NAMES },
  async ({ getDb }) => {
    const result = await getDb().execute(sql`
      SELECT
        EXISTS (SELECT 1 FROM attributes AS attribute) AS attributes,
        EXISTS (SELECT 1 FROM questions AS question) AS questions,
        EXISTS (SELECT 1 FROM modifiers AS modifier) AS modifiers,
        COALESCE(
          (
            SELECT featureSetting.value
            FROM settings AS featureSetting
            WHERE featureSetting.key = 'enabled_features'
            LIMIT 1
          ),
          ''
        ) AS configured,
        (
          EXISTS (SELECT 1 FROM logistics_agents AS logisticsAgent)
          OR EXISTS (
            SELECT 1
            FROM listings AS listing
            WHERE listing.uses_logistics = 1
          )
          OR EXISTS (
            SELECT 1
            FROM settings AS setting
            WHERE setting.key = 'has_logistics' AND setting.value = 'true'
          )
        ) AS logistics,
        EXISTS (SELECT 1 FROM api_keys AS apiKey) AS apiKeys,
        EXISTS (
          SELECT 1
          FROM attendees AS attendee
          WHERE attendee.kind = 'servicing'
        ) AS servicing,
        (
          EXISTS (
            SELECT 1
            FROM settings AS legacySetting
            WHERE legacySetting.key = 'show_public_site'
              AND legacySetting.value = 'true'
          )
        ) AS site
    `);
    const row = v.parse(ExistingFeatureUsageSchema, result.rows[0]);
    const configured = configuredFeatures(row.configured);
    const features: EnabledFeatures = {
      apiKeys: configured.apiKeys || asBoolean(row.apiKeys),
      attributes: configured.attributes || asBoolean(row.attributes),
      categories: configured.categories,
      externalSources: configured.externalSources,
      invoices: configured.invoices,
      logistics: configured.logistics || asBoolean(row.logistics),
      modifiers: configured.modifiers || asBoolean(row.modifiers),
      money: configured.money,
      questions: configured.questions || asBoolean(row.questions),
      servicing: configured.servicing || asBoolean(row.servicing),
      site: configured.site || asBoolean(row.site),
      subscriptions: configured.subscriptions,
      warehouse: configured.warehouse,
    };
    await getDb().batch([
      sql`INSERT OR REPLACE INTO settings (key, value) VALUES (${CONFIG_KEYS.ENABLED_FEATURES}, ${serializeEnabledFeatures(features)})`,
      sql`DELETE FROM settings WHERE key IN ('has_logistics', 'show_public_site')`,
    ]);
  },
);
