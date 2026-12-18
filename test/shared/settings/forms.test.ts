import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { ADDRESS_LOOKUP_PROVIDER_META } from "#shared/address-lookup/meta.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  settingsEndpointReturnPath,
  settingsFormTarget,
} from "#shared/settings/endpoints.ts";
import {
  SETTINGS_FORM_DEFINITIONS,
  SETTINGS_FORMS,
  settingsFormFieldAttributes,
  settingsFormFields,
} from "#shared/settings/forms.ts";
import { configurableTableLayouts } from "#shared/tables/configurable.ts";
import { formattingHint } from "#templates/components/formatting-hint.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages([
  "common",
  "settings",
  "address-lookup",
  "sms",
  "tickets",
]);

type FormName = keyof typeof SETTINGS_FORMS;
type SettingsFormDefinition = (typeof SETTINGS_FORM_DEFINITIONS)[number];

const single = (
  name: FormName,
  page: string,
  slug: string,
  fieldType: "checkbox" | "email" | "number" | "text" | "textarea",
  fieldName: string,
  routeLabel: string,
  stateField = fieldName,
) => ({
  action: `/admin/settings/${slug}`,
  fieldName,
  fieldType,
  formId: `settings-${slug}`,
  kind: "single" as const,
  name,
  returnPath: `/admin/settings/${page}`,
  routeLabel,
  stateField,
});

const multi = (
  name: FormName,
  page: string,
  slug: string,
  fieldNames: readonly string[],
  routeLabel: string,
) => ({
  action: `/admin/settings/${slug}`,
  fieldNames,
  formId: `settings-${slug}`,
  kind: "fields" as const,
  name,
  returnPath: `/admin/settings/${page}`,
  routeLabel,
});

/* jscpd:ignore-start -- static data, not code */
const EXPECTED_FORM_ROWS = [
  multi("tax", "payment", "tax", ["taxMode", "taxRate", "expectedTax"], "Tax"),
  single(
    "businessEmail",
    "emails",
    "business-email",
    "email",
    "businessEmail",
    "Business email",
  ),
  multi(
    "theme",
    "appearance",
    "theme",
    ["theme", "underlineLinks"],
    "Site theme",
  ),
  multi(
    "calendarFeeds",
    "advanced",
    "calendar-feeds",
    ["calendarFeedsEnabled", "calendarFeedsGroupBy"],
    "Calendar feeds",
  ),
  single("terms", "terms", "terms", "textarea", "termsAndConditions", "Terms"),
  single(
    "siteFooter",
    "appearance",
    "site-footer",
    "textarea",
    "siteFooter",
    "Site footer",
  ),
  multi(
    "promoteChobbleTickets",
    "promote-chobble-tickets",
    "promote-chobble-tickets",
    ["chobbleCreditOnSite", "chobbleCreditInEmails"],
    "Promote Chobble Tickets",
  ),
  single(
    "embedHosts",
    "embeds",
    "embed-hosts",
    "text",
    "embedHosts",
    "Embed host restrictions",
  ),
  single(
    "bookingFee",
    "payment",
    "booking-fee",
    "number",
    "bookingFee",
    "Order fee",
  ),
  single(
    "listingColumnOrder",
    "advanced",
    "listing-column-order",
    "text",
    "columnOrder",
    "Listing column order",
    "listingColumnOrder",
  ),
  single(
    "attendeeColumnOrder",
    "advanced",
    "attendee-column-order",
    "text",
    "columnOrder",
    "Attendee column order",
    "attendeeColumnOrder",
  ),
  single(
    "customCss",
    "appearance",
    "custom-css",
    "textarea",
    "customCss",
    "Custom CSS",
  ),
  single(
    "showPublicApi",
    "advanced",
    "show-public-api",
    "checkbox",
    "showPublicApi",
    "Public API",
  ),
  multi(
    "addressLookup",
    "advanced",
    "address-lookup",
    ["addressLookupProvider", "addressLookupApiKey"],
    "Address lookup settings",
  ),
  single(
    "externalOrder",
    "embeds",
    "external-order",
    "checkbox",
    "externalOrderEnabled",
    "External order buttons",
  ),
  multi(
    "warehouse",
    "warehouse",
    "warehouse",
    ["warehouseReservedReady"],
    "Warehouse settings",
  ),
  multi(
    "googleWallet",
    "advanced",
    "google-wallet",
    [
      "googleWalletIssuerId",
      "googleWalletServiceAccountEmail",
      "googleWalletServiceAccountKey",
    ],
    "Google Wallet",
  ),
  multi(
    "appleWallet",
    "advanced",
    "apple-wallet",
    [
      "appleWalletPassTypeId",
      "appleWalletTeamId",
      "appleWalletSigningCert",
      "appleWalletSigningKey",
      "appleWalletWwdrCert",
    ],
    "Apple Wallet",
  ),
  multi(
    "smsGateway",
    "advanced",
    "sms-gateway",
    [
      "smsGatewayUsername",
      "smsGatewayPassword",
      "smsGatewayPassphrase",
      "smsGatewayBaseUrl",
      "smsGatewayWebhookSecret",
    ],
    "SMS gateway settings",
  ),
];
/* jscpd:ignore-end */

const definitionRow = (definition: SettingsFormDefinition) => {
  const { action, id } = settingsFormTarget(definition.name);
  const base = {
    action,
    formId: id,
    kind: definition.kind,
    name: definition.name,
    returnPath: settingsEndpointReturnPath(definition.name),
    routeLabel: definition.routeLabel,
  };
  if (definition.kind === "fields") {
    return { ...base, fieldNames: definition.fields().map((f) => f.name) };
  }
  const field = definition.field();
  return {
    ...base,
    fieldName: field.name,
    fieldType: field.type,
    stateField: definition.stateField,
  };
};

const copyKeys = (): string[] =>
  SETTINGS_FORM_DEFINITIONS.flatMap(({ copy }) => {
    const keys: (string | undefined)[] = [
      copy.descriptionKey,
      "footerHtmlKey" in copy ? copy.footerHtmlKey : undefined,
      "footerKey" in copy ? copy.footerKey : undefined,
      "submitLabelKey" in copy ? copy.submitLabelKey : undefined,
      copy.titleKey,
    ];
    return keys.filter((key): key is string => key !== undefined);
  });

describe("settings form schema", () => {
  it("declares the generated settings forms, index, and unique ids", () => {
    const rows = SETTINGS_FORM_DEFINITIONS.map(definitionRow);
    expect(rows).toEqual(EXPECTED_FORM_ROWS);
    expect(Object.keys(SETTINGS_FORMS)).toEqual(rows.map((row) => row.name));
    for (const key of ["name", "action", "formId"] as const) {
      expect(new Set(rows.map((row) => row[key])).size).toBe(rows.length);
    }
    for (const definition of SETTINGS_FORM_DEFINITIONS) {
      if (definition.kind !== "fields") continue;
      const names = definition.fields().map((field) => field.name);
      expect(new Set(names).size).toBe(names.length);
    }
    const messages = en as Record<string, string>;
    expect(copyKeys().filter((key) => !(key in messages))).toEqual([]);
  });

  it("declares every multi-field form's #shared/forms fields", () => {
    expect(SETTINGS_FORMS.tax.fields()).toEqual([
      {
        invalidMessage: en["settings.tax_invalid"],
        label: "",
        name: "taxMode",
        options: [
          { label: en["settings.tax_none"], value: "none" },
          { label: en["settings.tax_add"], value: "add_to_total" },
          { label: en["settings.tax_included"], value: "calculate_from_total" },
        ],
        required: true,
        requiredMessage: en["settings.tax_invalid"],
        type: "radio",
      },
      {
        autocomplete: "off",
        inputmode: "decimal",
        label: en["settings.tax_rate"],
        name: "taxRate",
        pattern: "[0-9]+([.][0-9]{1,2})?",
        raw: true,
        type: "text",
      },
      { label: "", name: "expectedTax", type: "hidden" },
    ]);
    expect(SETTINGS_FORMS.theme.fields()).toEqual([
      {
        invalidMessage: en["error.invalid_theme"],
        label: "",
        name: "theme",
        options: [
          { label: en["settings.theme_light"], value: "light" },
          { label: en["settings.theme_dark"], value: "dark" },
        ],
        required: true,
        requiredMessage: en["error.invalid_theme"],
        type: "radio",
      },
      {
        hint: en["settings.underline_links_hint"],
        label: en["settings.underline_links"],
        labelClass: "checkbox",
        name: "underlineLinks",
        type: "checkbox",
      },
    ]);
    expect(SETTINGS_FORMS.calendarFeeds.fields()).toEqual([
      {
        label: en["settings.calendar_feeds_enabled"],
        name: "calendarFeedsEnabled",
        type: "checkbox",
      },
      {
        allowUnknown: true,
        label: en["settings.calendar_feeds_group_by"],
        name: "calendarFeedsGroupBy",
        options: [
          {
            label: en["settings.calendar_feeds_group_by_attendees"],
            value: "attendees",
          },
          {
            label: en["settings.calendar_feeds_group_by_listings"],
            value: "listings",
          },
        ],
        type: "select",
      },
    ]);
    expect(SETTINGS_FORMS.promoteChobbleTickets.fieldsClass).toBe("checkboxes");
    expect(SETTINGS_FORMS.promoteChobbleTickets.fields()).toEqual([
      {
        label: en["settings.chobble_credit_on_site"],
        labelClass: "checkbox",
        name: "chobbleCreditOnSite",
        type: "checkbox",
      },
      {
        label: en["settings.chobble_credit_in_emails"],
        labelClass: "checkbox",
        name: "chobbleCreditInEmails",
        type: "checkbox",
      },
    ]);
    const [providerField, apiKeyField] = SETTINGS_FORMS.addressLookup.fields();
    expect(providerField.options[0]).toEqual({
      label: en["address_lookup.settings.provider_none"],
      value: "none",
    });
    expect(providerField.options[1]).toEqual({
      label: ADDRESS_LOOKUP_PROVIDER_META.easypostcodes.label,
      value: "easypostcodes",
    });
    expect(providerField).toMatchObject({
      invalidMessage: en["address_lookup.settings.provider_invalid"],
      label: en["address_lookup.settings.provider"],
      name: "addressLookupProvider",
      required: true,
      requiredMessage: en["address_lookup.settings.provider_invalid"],
      type: "select",
    });
    expect(apiKeyField).toEqual({
      autocomplete: "off",
      configuredStateField: "addressLookupApiKeyConfigured",
      label: en["address_lookup.settings.api_key"],
      maxlength: MAX_INPUT_LENGTH,
      name: "addressLookupApiKey",
      placeholder: en["address_lookup.settings.api_key_placeholder"],
      secret: true,
      type: "password",
    });
    expect(SETTINGS_FORMS.warehouse.fieldsClass).toBe("checkboxes");
    expect(SETTINGS_FORMS.warehouse.fields()).toEqual([
      {
        hint: en["settings.warehouse_reserved_ready_hint"],
        label: en["settings.warehouse_reserved_ready"],
        labelClass: "checkbox",
        name: "warehouseReservedReady",
        type: "checkbox",
      },
    ]);
  });

  it("declares every single-field form and resolves endpoint fields", () => {
    expect(SETTINGS_FORMS.businessEmail.field()).toEqual({
      autocomplete: "off",
      invalidMessage: en["error.email_format"],
      label: en["settings.business_email"],
      name: "businessEmail",
      placeholder: en["settings.business_email_placeholder"],
      type: "email",
    });
    expect(SETTINGS_FORMS.terms.field()).toEqual({
      hintHtml: formattingHint(),
      label: en["settings.terms"],
      markdown: true,
      name: "termsAndConditions",
      placeholder: en["settings.terms_placeholder"],
      type: "textarea",
    });
    expect(SETTINGS_FORMS.siteFooter.field()).toEqual({
      hintHtml: formattingHint(),
      label: en["settings.site_footer"],
      markdown: true,
      name: "siteFooter",
      type: "textarea",
    });
    expect(SETTINGS_FORMS.embedHosts.field()).toEqual({
      autocomplete: "off",
      label: en["settings.embed_hosts_label"],
      name: "embedHosts",
      placeholder: en["settings.embed_hosts_placeholder"],
      type: "text",
    });
    expect(SETTINGS_FORMS.bookingFee.field()).toEqual({
      autocomplete: "off",
      label: en["settings.booking_fee_label"],
      max: 10,
      min: 0,
      name: "bookingFee",
      required: true,
      requiredMessage: en["error.booking_fee_range"],
      step: "0.1",
      type: "number",
    });
    expect(SETTINGS_FORMS.customCss.field()).toEqual({
      label: en["settings.advanced.custom_css_label"],
      name: "customCss",
      placeholder: t("settings.advanced.custom_css_placeholder"),
      type: "textarea",
    });
    expect(SETTINGS_FORMS.showPublicApi.field()).toEqual({
      label: en["common.enabled"],
      labelClass: "checkbox",
      name: "showPublicApi",
      type: "checkbox",
    });
    expect(SETTINGS_FORMS.externalOrder.field()).toEqual({
      label: en["common.enabled"],
      labelClass: "checkbox",
      name: "externalOrderEnabled",
      type: "checkbox",
    });
    for (const [form, layout] of [
      [SETTINGS_FORMS.listingColumnOrder, configurableTableLayouts.listing],
      [SETTINGS_FORMS.attendeeColumnOrder, configurableTableLayouts.attendee],
    ] as const) {
      expect(form.field()).toEqual({
        autocomplete: "off",
        defaultValue: layout.defaultTemplate,
        label: en["settings.column_order.label"],
        name: "columnOrder",
        placeholder: layout.defaultTemplate,
        type: "text",
      });
      expect(form.copy.footerText?.()).toBe(
        `${en["settings.column_order.available"]} ${layout.keys
          .map((key) => `{{${key}}}`)
          .join(", ")}`,
      );
    }
    expect(settingsFormFields("customDomain")).toEqual([
      {
        label: en["settings.advanced.domain_label"],
        name: "customDomain",
        type: "text",
      },
    ]);
    expect(settingsFormFields("bookingFee")).toEqual([
      SETTINGS_FORMS.bookingFee.field(),
    ]);
    expect(settingsFormFields("tax")).toEqual(SETTINGS_FORMS.tax.fields());
    expect(settingsFormFields("emailTest")).toEqual([]);
    expect(
      settingsFormFieldAttributes("businessEmail", "businessEmail"),
    ).toEqual({ maxlength: 250, name: "businessEmail" });
    expect(
      settingsFormFieldAttributes("appleWallet", "appleWalletWwdrCert"),
    ).toEqual({ maxlength: 10240, name: "appleWalletWwdrCert" });
    expect(() =>
      settingsFormFieldAttributes("businessEmail", "not_a_field"),
    ).toThrow("Settings field does not exist: not_a_field");
  });
});
