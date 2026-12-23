import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { CONFIG_KEYS } from "#shared/settings/registry.ts";
import {
  choiceOrDefault,
  choiceSettingOptions,
  VALUE_SETTING_DEFAULTS,
  VALUE_SETTING_DEFINITIONS,
} from "#shared/settings/values.ts";

/** One switch or choice as the test names it: key, kind, default, options,
 *  and the accessors it leaves out. */
const valueRow = (definition: (typeof VALUE_SETTING_DEFINITIONS)[number]) => [
  definition.key,
  definition.kind,
  definition.default,
  "options" in definition ? [...definition.options] : null,
  "access" in definition ? definition.access : null,
];

/* jscpd:ignore-start -- static data, not code */
const EXPECTED_VALUE_ROWS = [
  ["auto_purge_orphans", "bool", true, null, "readOnly"],
  ["calendar_feeds_enabled", "bool", false, null, null],
  ["chobble_credit_in_emails", "bool", false, null, "readOnly"],
  ["chobble_credit_on_site", "bool", false, null, "readOnly"],
  ["contact_form_enabled", "bool", false, null, null],
  ["custom_css_bunny_fonts", "bool", false, null, "readOnly"],
  ["external_order_enabled", "bool", false, null, null],
  ["order_enabled", "bool", false, null, null],
  ["reviews_enabled", "bool", false, null, null],
  ["show_public_api", "bool", false, null, null],
  ["square_sandbox", "bool", false, null, "none"],
  ["underline_links", "bool", false, null, null],
  ["warehouse_reserved_ready", "bool", false, null, null],
  ["welcome_enabled", "bool", false, null, null],
  [
    "calendar_feeds_group_by",
    "choice",
    "attendees",
    ["attendees", "listings"],
    null,
  ],
  ["listing_mode", "choice", "text", ["text", "image"], null],
  [
    "public_listings_mode",
    "choice",
    "default",
    ["default", "submenu", "categories", "hidden"],
    null,
  ],
  [
    "address_lookup_provider",
    "choice",
    "none",
    ["none", "easypostcodes"],
    "none",
  ],
  ["superuser_choice", "choice", "", ["", "self-managed", "enabled"], null],
  ["theme", "choice", "light", ["light", "dark"], null],
];
/* jscpd:ignore-end */

describe("settings values", () => {
  it("declares exactly the switch and choice settings", () => {
    expect(VALUE_SETTING_DEFINITIONS.map(valueRow)).toEqual(
      EXPECTED_VALUE_ROWS,
    );
  });

  it("takes each default from its setting entry", () => {
    expect(VALUE_SETTING_DEFAULTS).toEqual(
      Object.fromEntries(EXPECTED_VALUE_ROWS.map((row) => [row[0], row[2]])),
    );
  });

  it("does not grant access for a near match to a superuser choice", () => {
    const choice = choiceOrDefault(CONFIG_KEYS.SUPERUSER_CHOICE);
    for (const raw of [
      "disabled",
      "Enabled",
      "self managed",
      "self_managed",
      "superuser",
    ]) {
      expect(choice(raw)).toBe("");
    }
  });

  it("lists choice options in the declared order with their labels", () => {
    expect(
      choiceSettingOptions(CONFIG_KEYS.THEME, {
        dark: "label.dark",
        light: "label.light",
      }),
    ).toEqual([
      { labelKey: "label.light", value: "light" },
      { labelKey: "label.dark", value: "dark" },
    ]);
  });
});
