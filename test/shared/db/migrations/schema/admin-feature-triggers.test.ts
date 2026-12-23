import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { ADMIN_FEATURE_TRIGGERS } from "#db/migrations/schema/admin-feature-triggers.ts";

const SETTINGS_USE = { settings: ["key", "value"] } as const;

const triggerContract = (trigger: (typeof ADMIN_FEATURE_TRIGGERS)[number]) => ({
  condition:
    trigger.sql.sql
      .match(/\nWHEN ([\s\S]+?)\nBEGIN/)?.[1]
      ?.replaceAll(/\s+/g, " ") ?? null,
  event: trigger.sql.sql.split("\n")[1],
  name: trigger.name,
  table: trigger.table,
  uses: trigger.uses,
});

/** The two triggers for a column that puts a feature in use. */
const columnTriggers = (
  feature: string,
  table: string,
  column: string,
  inUse: string,
) =>
  (
    [
      ["insert", `AFTER INSERT ON ${table}`],
      ["update", `AFTER UPDATE OF ${column} ON ${table}`],
    ] as const
  ).map(([event, sql]) => ({
    condition: `NEW.${column} ${inUse}`,
    event: sql,
    name: `trg_admin_feature_${feature}_${table}_${event}`,
    table,
    uses: { [table]: [column], ...SETTINGS_USE },
  }));

it("declares every feature trigger source and dependency", () => {
  expect(ADMIN_FEATURE_TRIGGERS.map(triggerContract)).toEqual([
    {
      condition: null,
      event: "AFTER INSERT ON attributes",
      name: "trg_admin_feature_attributes_insert",
      table: "attributes",
      uses: { attributes: [], ...SETTINGS_USE },
    },
    {
      condition: null,
      event: "AFTER UPDATE OF name, sort_order ON attributes",
      name: "trg_admin_feature_attributes_update",
      table: "attributes",
      uses: { attributes: ["name", "sort_order"], ...SETTINGS_USE },
    },
    {
      condition: null,
      event: "AFTER INSERT ON questions",
      name: "trg_admin_feature_questions_insert",
      table: "questions",
      uses: { questions: [], ...SETTINGS_USE },
    },
    {
      condition: null,
      event:
        "AFTER UPDATE OF text, sort_order, display_type, assign_all ON questions",
      name: "trg_admin_feature_questions_update",
      table: "questions",
      uses: {
        questions: ["text", "sort_order", "display_type", "assign_all"],
        ...SETTINGS_USE,
      },
    },
    {
      condition: null,
      event: "AFTER INSERT ON modifiers",
      name: "trg_admin_feature_modifiers_insert",
      table: "modifiers",
      uses: { modifiers: [], ...SETTINGS_USE },
    },
    {
      condition: null,
      event:
        "AFTER UPDATE OF name, calc_kind, calc_value, direction, active, trigger, code, code_index, scope, stock, max_per_order, min_subtotal, min_visits ON modifiers",
      name: "trg_admin_feature_modifiers_update",
      table: "modifiers",
      uses: {
        modifiers: [
          "name",
          "calc_kind",
          "calc_value",
          "direction",
          "active",
          "trigger",
          "code",
          "code_index",
          "scope",
          "stock",
          "max_per_order",
          "min_subtotal",
          "min_visits",
        ],
        ...SETTINGS_USE,
      },
    },
    {
      condition: null,
      event: "AFTER INSERT ON logistics_agents",
      name: "trg_admin_feature_logistics_agents_insert",
      table: "logistics_agents",
      uses: { logistics_agents: [], ...SETTINGS_USE },
    },
    {
      condition: null,
      event: "AFTER UPDATE OF name ON logistics_agents",
      name: "trg_admin_feature_logistics_agents_update",
      table: "logistics_agents",
      uses: { logistics_agents: ["name"], ...SETTINGS_USE },
    },
    ...columnTriggers("logistics", "listings", "uses_logistics", "= 1"),
    {
      condition: null,
      event: "AFTER INSERT ON api_keys",
      name: "trg_admin_feature_api_keys_insert",
      table: "api_keys",
      uses: { api_keys: [], ...SETTINGS_USE },
    },
    {
      condition: "NEW.kind = 'servicing'",
      event: "AFTER INSERT ON attendees",
      name: "trg_admin_feature_servicing_insert",
      table: "attendees",
      uses: { attendees: ["kind"], ...SETTINGS_USE },
    },
    {
      condition: "NEW.kind = 'servicing'",
      event: "AFTER UPDATE OF kind, pii_blob ON attendees",
      name: "trg_admin_feature_servicing_update",
      table: "attendees",
      uses: { attendees: ["kind", "pii_blob"], ...SETTINGS_USE },
    },
    ...columnTriggers("subscriptions", "listings", "recurring_price", "> 0"),
    ...columnTriggers(
      "subscriptions",
      "listing_attendees",
      "subscription_status",
      "IN ('active', 'incomplete', 'past_due', 'paused', 'trialing', 'unpaid') AND NOT EXISTS ( SELECT 1 FROM settings AS setting WHERE setting.key = 'enabled_features' AND json_type(setting.value, '$.subscriptions') = 'true' )",
    ),
  ]);
});
