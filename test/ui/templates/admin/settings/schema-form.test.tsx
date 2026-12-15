import { assert, assertStringIncludes } from "@std/assert";
import { describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { t } from "#i18n";
import type { SettingsFormConfig } from "#shared/settings/form-schema.ts";
import { SETTINGS_FORMS } from "#shared/settings/forms.ts";
import { settingsForm } from "#templates/admin/settings/schema-form.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const state = {
  addressLookupApiKeyConfigured: false,
  addressLookupProvider: "none",
  attendeeColumnOrder: "",
  bookingFee: "1.5",
  businessEmail: "ops@example.com",
  calendarFeedsEnabled: false,
  calendarFeedsGroupBy: "attendees",
  chobbleCreditInEmails: false,
  chobbleCreditOnSite: false,
  customCss: "body { color: red; }",
  embedHosts: "example.com",
  expectedTax: '{"mode":"none"}',
  externalOrderEnabled: true,
  listingColumnOrder: "",
  showPublicApi: true,
  siteFooter: "",
  taxMode: "none",
  taxRate: "",
  termsAndConditions: "Be kind.",
  theme: "light",
  underlineLinks: false,
  warehouseReservedReady: false,
};

/** The forms this state fits. The credential forms have their own test. */
type StateFormName = Exclude<
  keyof typeof SETTINGS_FORMS,
  "appleWallet" | "googleWallet" | "smsGateway"
>;

const htmlFor = (name: StateFormName): string =>
  String(settingsForm(SETTINGS_FORMS[name], state));

describe("settingsForm", () => {
  it("renders a text setting from the schema", () => {
    const html = htmlFor("businessEmail");

    expectIncludesAll(html, [
      'action="/admin/settings/business-email"',
      'id="settings-business-email"',
      'name="businessEmail"',
      'type="email"',
      'value="ops@example.com"',
    ]);
  });

  it("renders an empty text value when the state has no value", () => {
    const html = String(
      settingsForm(SETTINGS_FORMS.businessEmail, { businessEmail: undefined }),
    );
    const input = html.match(/<input[^>]*name="businessEmail"[^>]*>/)?.[0];

    assertStringIncludes(input ?? "", 'type="email"');
    assert(!(input ?? "").includes("value="));
  });

  it("keeps a number written in the state as it was written", () => {
    const html = String(
      settingsForm(SETTINGS_FORMS.bookingFee, { bookingFee: 0 }),
    );

    expectIncludesAll(html, ['name="bookingFee"', 'type="number" value="0"']);
  });

  it("takes its action and form id from the endpoint it names", () => {
    // A probe definition that names an endpoint whose id its path cannot
    // give, so an id built from the action would fail this test. The registry
    // locks each name to its literal value, so the probe needs a cast.
    const probe = {
      ...SETTINGS_FORMS.businessEmail,
      name: "emailTemplatesAdmin" as const,
    };
    const html = String(settingsForm(probe, state));

    expectIncludesAll(html, [
      'action="/admin/settings/email-templates/admin"',
      'id="settings-email-tpl-admin"',
    ]);
  });

  it("renders schema footer copy for text settings", () => {
    const html = htmlFor("embedHosts");

    expectIncludesAll(html, [
      'name="embedHosts"',
      "Use *.example.com to allow all subdomains",
    ]);
  });

  it("renders a textarea setting with its schema options", () => {
    const html = htmlFor("terms");

    expectIncludesAll(html, [
      'action="/admin/settings/terms"',
      'name="termsAndConditions"',
      "data-markdown-preview",
      "Be kind.",
      "Formatting",
    ]);
  });

  it("renders trusted html description copy from the schema", () => {
    const html = htmlFor("showPublicApi");

    expectIncludesAll(html, ['href="/admin/guide#api"', "API guide"]);
  });

  it("renders a boolean setting from the schema", () => {
    const html = htmlFor("externalOrder");

    expectIncludesAll(html, [
      'action="/admin/settings/external-order"',
      'name="externalOrderEnabled"',
      '<input checked name="externalOrderEnabled" type="checkbox" value="true">',
      "Enabled",
    ]);
  });
});

describe("settingsForm multi-field forms", () => {
  it("renders the tax rate as decimal text and preserves the expected policy", () => {
    const html = String(
      settingsForm(SETTINGS_FORMS.tax, {
        expectedTax: '{"mode":"calculate_from_total","rateBasisPoints":725}',
        taxMode: "calculate_from_total",
        taxRate: "7.25",
      }),
    );
    expectIncludesAll(html, [
      'action="/admin/settings/tax"',
      'checked name="taxMode" type="radio" value="calculate_from_total"',
      'inputmode="decimal"',
      'name="taxRate"',
      'pattern="[0-9]+([.][0-9]{1,2})?"',
      'type="text" value="7.25"',
      'name="expectedTax"',
      'type="hidden"',
      "&quot;rateBasisPoints&quot;:725",
    ]);
  });
  const themeState = { theme: "dark", underlineLinks: false };

  it("checks exactly the radio matching the saved value", () => {
    const html = String(settingsForm(SETTINGS_FORMS.theme, themeState));

    expectIncludesAll(html, [
      '<fieldset class="radios">',
      '<input checked name="theme" type="radio" value="dark">',
      '<input name="theme" type="radio" value="light">',
    ]);
  });

  it("renders the checkbox with its class and hint, unchecked", () => {
    const html = String(settingsForm(SETTINGS_FORMS.theme, themeState));

    expectIncludesAll(html, [
      '<label class="checkbox">',
      '<input name="underlineLinks" type="checkbox" value="true">',
      "<small>Underline links everywhere, including the navigation.",
    ]);
  });

  it("checks the checkbox when the setting is on", () => {
    const html = String(
      settingsForm(SETTINGS_FORMS.theme, {
        theme: "light",
        underlineLinks: true,
      }),
    );

    assertStringIncludes(
      html,
      '<input checked name="underlineLinks" type="checkbox" value="true">',
    );
  });

  it("renders the promotion choices in one checkboxes row with the reason", () => {
    const html = String(
      settingsForm(SETTINGS_FORMS.promoteChobbleTickets, state),
    );

    expectIncludesAll(html, [
      '<fieldset class="checkboxes">',
      '<input name="chobbleCreditOnSite" type="checkbox" value="true">',
      '<input name="chobbleCreditInEmails" type="checkbox" value="true">',
      "Word of mouth is our only advertising.",
    ]);
  });

  it("labels a labelFor select separately and selects the saved value", () => {
    const html = String(
      settingsForm(SETTINGS_FORMS.calendarFeeds, {
        calendarFeedsEnabled: true,
        calendarFeedsGroupBy: "listings",
      }),
    );

    expectIncludesAll(html, [
      '<label for="calendarFeedsGroupBy">Group feed entries by</label>',
      '<select id="calendarFeedsGroupBy" name="calendarFeedsGroupBy">',
      '<option selected value="listings">Listings</option>',
      '<option value="attendees">Customers</option>',
      '<input checked name="calendarFeedsEnabled" type="checkbox" value="true">',
    ]);
  });

  it("builds select options at render time and masks a stored secret", () => {
    const html = String(
      settingsForm(SETTINGS_FORMS.addressLookup, {
        addressLookupApiKeyConfigured: true,
        addressLookupProvider: "easypostcodes",
      }),
    );

    // No labelFor: the label wraps the select, and the select has no id.
    expectIncludesAll(html, [
      '<label>Provider<select name="addressLookupProvider">',
      '<option value="none">None (type addresses manually)</option>',
      '<option selected value="easypostcodes">',
    ]);
    const secret = html.match(
      /<input[^>]*name="addressLookupApiKey"[^>]*>/,
    )?.[0];
    assertStringIncludes(secret ?? "", 'type="password"');
    assertStringIncludes(secret ?? "", `value="${MASK_SENTINEL}"`);
  });

  it("leaves the secret input empty when nothing is stored", () => {
    const html = String(
      settingsForm(SETTINGS_FORMS.addressLookup, {
        addressLookupApiKeyConfigured: false,
        addressLookupProvider: "none",
      }),
    );

    const secret = html.match(
      /<input[^>]*name="addressLookupApiKey"[^>]*>/,
    )?.[0];
    assert(!html.includes(MASK_SENTINEL));
    assert(!(secret ?? "").includes("value="));
    assertStringIncludes(html, '<option selected value="none">');
  });
});

/** A text-form probe: businessEmail's identity with schema options layered on
 *  top, standing in for definitions that use the newer schema options. The
 *  registry locks each definition to its literal values, so probes need a
 *  cast. */
type TextSettingsForm = Extract<SettingsFormConfig, { kind: "text" }>;
type TextCopyOverrides = {
  [K in keyof TextSettingsForm["copy"]]?:
    | TextSettingsForm["copy"][K]
    | undefined;
};

const textProbe = (
  extras: Partial<Omit<TextSettingsForm, "copy" | "kind" | "stateField">>,
  copyExtras: TextCopyOverrides = {},
): TextSettingsForm & { readonly stateField: "businessEmail" } => {
  const base = SETTINGS_FORMS.businessEmail;
  const copy = Object.fromEntries(
    Object.entries({ ...base.copy, ...copyExtras }).filter(
      ([, value]) => value !== undefined,
    ),
  ) as TextSettingsForm["copy"];
  return {
    ...base,
    ...extras,
    copy,
  };
};

describe("settingsForm schema options", () => {
  it("renders no placeholder when the copy declares none", () => {
    const html = String(
      settingsForm(
        textProbe(
          {},
          { placeholderKey: undefined, placeholderText: undefined },
        ),
        state,
      ),
    );

    assertStringIncludes(html, 'name="businessEmail"');
    assert(!html.includes("placeholder"));
  });

  it("builds placeholder and footer text at render time", () => {
    const html = String(
      settingsForm(
        textProbe(
          {},
          {
            footerKey: undefined,
            footerText: () => "Built footer note",
            placeholderKey: undefined,
            placeholderText: () => "Built placeholder",
          },
        ),
        state,
      ),
    );

    expectIncludesAll(html, [
      'placeholder="Built placeholder"',
      "<p><small>Built footer note</small></p>",
    ]);
  });

  it("forwards number input constraints to the field", () => {
    const html = String(
      settingsForm(
        textProbe({
          inputType: "number",
          max: 10,
          min: 0,
          minlength: 2,
          required: true,
          step: "0.1",
        }),
        state,
      ),
    );

    const input = html.match(/<input[^>]*name="businessEmail"[^>]*>/)?.[0];
    assertStringIncludes(input ?? "", 'type="number"');
    assertStringIncludes(input ?? "", 'max="10"');
    assertStringIncludes(input ?? "", 'min="0"');
    assertStringIncludes(input ?? "", 'minlength="2"');
    assertStringIncludes(input ?? "", 'step="0.1"');
    assertStringIncludes(input ?? "", "required");
  });

  it("renders a block html description without the paragraph wrapper", () => {
    const html = String(
      settingsForm(
        textProbe(
          {},
          {
            descriptionHtml: "block",
            descriptionKey: "settings.advanced.public_api_hint",
          },
        ),
        state,
      ),
    );

    const description = t("settings.advanced.public_api_hint");
    assertStringIncludes(html, `<div class="prose">${description}</div>`);
    assert(!html.includes(`<p>${description}</p>`));
  });

  it("shows the placeholder as the value when nothing is saved yet", () => {
    const probe = textProbe({ valueFallback: "placeholder" });
    const empty = String(settingsForm(probe, { businessEmail: "" }));
    const saved = String(settingsForm(probe, state));

    assertStringIncludes(empty, 'value="contact@example.com"');
    assertStringIncludes(saved, 'value="ops@example.com"');
  });
});
