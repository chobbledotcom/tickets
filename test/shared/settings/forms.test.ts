import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import {
  settingsEndpointReturnPath,
  settingsFormTarget,
} from "#shared/settings/endpoints.ts";
import {
  SETTINGS_FORM_DEFINITIONS,
  SETTINGS_FORMS,
  settingsFormFieldAttributes,
} from "#shared/settings/forms.ts";
import { configurableTableLayouts } from "#shared/tables/configurable.ts";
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

/** Expected identity of a form that edits one setting via one field. */
const single = (
  name: FormName,
  returnPath: string,
  fieldType: "checkbox" | "email" | "number" | "text" | "textarea",
  action: string,
  formId: string,
  fieldName: string,
  routeLabel: string,
  stateField = fieldName,
) => ({
  action,
  fieldName,
  fieldType,
  formId,
  kind: "single" as const,
  name,
  returnPath,
  routeLabel,
  stateField,
});

/** Expected identity of a form that saves several fields together. */
const multi = (
  name: FormName,
  returnPath: string,
  action: string,
  formId: string,
  fieldNames: readonly string[],
  routeLabel: string,
) => ({
  action,
  fieldNames,
  formId,
  kind: "fields" as const,
  name,
  returnPath,
  routeLabel,
});

/* jscpd:ignore-start -- static data, not code */
const EXPECTED_FORM_ROWS = [
  multi(
    "tax",
    "/admin/settings/payment",
    "/admin/settings/tax",
    "settings-tax",
    ["taxMode", "taxRate", "expectedTax"],
    "Tax",
  ),
  single(
    "businessEmail",
    "/admin/settings/emails",
    "email",
    "/admin/settings/business-email",
    "settings-business-email",
    "businessEmail",
    "Business email",
  ),
  multi(
    "theme",
    "/admin/settings/appearance",
    "/admin/settings/theme",
    "settings-theme",
    ["theme", "underlineLinks"],
    "Site theme",
  ),
  multi(
    "calendarFeeds",
    "/admin/settings/advanced",
    "/admin/settings/calendar-feeds",
    "settings-calendar-feeds",
    ["calendarFeedsEnabled", "calendarFeedsGroupBy"],
    "Calendar feeds",
  ),
  single(
    "terms",
    "/admin/settings/terms",
    "textarea",
    "/admin/settings/terms",
    "settings-terms",
    "termsAndConditions",
    "Terms",
  ),
  single(
    "siteFooter",
    "/admin/settings/appearance",
    "textarea",
    "/admin/settings/site-footer",
    "settings-site-footer",
    "siteFooter",
    "Site footer",
  ),
  multi(
    "promoteChobbleTickets",
    "/admin/settings/promote-chobble-tickets",
    "/admin/settings/promote-chobble-tickets",
    "settings-promote-chobble-tickets",
    ["chobbleCreditOnSite", "chobbleCreditInEmails"],
    "Promote Chobble Tickets",
  ),
  single(
    "embedHosts",
    "/admin/settings/embeds",
    "text",
    "/admin/settings/embed-hosts",
    "settings-embed-hosts",
    "embedHosts",
    "Embed host restrictions",
  ),
  single(
    "bookingFee",
    "/admin/settings/payment",
    "number",
    "/admin/settings/booking-fee",
    "settings-booking-fee",
    "bookingFee",
    "Order fee",
  ),
  single(
    "listingColumnOrder",
    "/admin/settings/advanced",
    "text",
    "/admin/settings/listing-column-order",
    "settings-listing-column-order",
    "columnOrder",
    "Listing column order",
    "listingColumnOrder",
  ),
  single(
    "attendeeColumnOrder",
    "/admin/settings/advanced",
    "text",
    "/admin/settings/attendee-column-order",
    "settings-attendee-column-order",
    "columnOrder",
    "Attendee column order",
    "attendeeColumnOrder",
  ),
  single(
    "customCss",
    "/admin/settings/appearance",
    "textarea",
    "/admin/settings/custom-css",
    "settings-custom-css",
    "customCss",
    "Custom CSS",
  ),
  single(
    "showPublicApi",
    "/admin/settings/advanced",
    "checkbox",
    "/admin/settings/show-public-api",
    "settings-show-public-api",
    "showPublicApi",
    "Public API",
  ),
  multi(
    "addressLookup",
    "/admin/settings/advanced",
    "/admin/settings/address-lookup",
    "settings-address-lookup",
    ["addressLookupProvider", "addressLookupApiKey"],
    "Address lookup settings",
  ),
  single(
    "externalOrder",
    "/admin/settings/embeds",
    "checkbox",
    "/admin/settings/external-order",
    "settings-external-order",
    "externalOrderEnabled",
    "External order buttons",
  ),
  multi(
    "warehouse",
    "/admin/settings/warehouse",
    "/admin/settings/warehouse",
    "settings-warehouse",
    ["warehouseReservedReady"],
    "Warehouse settings",
  ),
  multi(
    "googleWallet",
    "/admin/settings/advanced",
    "/admin/settings/google-wallet",
    "settings-google-wallet",
    [
      "googleWalletIssuerId",
      "googleWalletServiceAccountEmail",
      "googleWalletServiceAccountKey",
    ],
    "Google Wallet",
  ),
  multi(
    "appleWallet",
    "/admin/settings/advanced",
    "/admin/settings/apple-wallet",
    "settings-apple-wallet",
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
    "/admin/settings/advanced",
    "/admin/settings/sms-gateway",
    "settings-sms-gateway",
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

const endpointRow = (definition: SettingsFormDefinition) => {
  const { action, id } = settingsFormTarget(definition.name);
  return {
    action,
    formId: id,
    returnPath: settingsEndpointReturnPath(definition.name),
  };
};

const definitionRow = (definition: SettingsFormDefinition) => {
  if (definition.kind === "fields") {
    return {
      ...endpointRow(definition),
      fieldNames: definition.fields.map((field) => field.fieldName),
      kind: definition.kind,
      name: definition.name,
      routeLabel: definition.routeLabel,
    };
  }
  const field = definition.field();
  return {
    ...endpointRow(definition),
    fieldName: field.name,
    fieldType: field.type,
    kind: definition.kind,
    name: definition.name,
    routeLabel: definition.routeLabel,
    stateField: definition.stateField,
  };
};

const specCopyKeys = (definition: SettingsFormDefinition): string[] =>
  definition.kind === "fields"
    ? definition.fields.flatMap((spec) => [
        ...["labelKey", "hintKey", "placeholderKey", "invalidKey"].flatMap(
          (property) => {
            const value = (spec as Record<string, unknown>)[property];
            return typeof value === "string" ? [value] : [];
          },
        ),
        ...("options" in spec && Array.isArray(spec.options)
          ? spec.options.map((option) => option.labelKey)
          : []),
      ])
    : [];

const copyKeys = (): string[] =>
  SETTINGS_FORM_DEFINITIONS.flatMap((definition) =>
    [
      definition.copy.descriptionKey,
      "footerKey" in definition.copy ? definition.copy.footerKey : null,
      "submitLabelKey" in definition.copy
        ? definition.copy.submitLabelKey
        : null,
      definition.copy.titleKey,
      ...specCopyKeys(definition),
    ].filter((key): key is string => key !== null),
  );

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
      const names = definition.fields.map((field) => field.fieldName);
      expect(new Set(names).size).toBe(names.length);
    }
    const messages = en as Record<string, string>;
    expect(copyKeys().filter((key) => !(key in messages))).toEqual([]);
  });

  it("declares state fields, options, patterns, and classes on multi-field forms", () => {
    for (const [form, expectedState] of [
      [SETTINGS_FORMS.tax, ["taxMode", "taxRate", "expectedTax"]],
      [SETTINGS_FORMS.theme, ["theme", "underlineLinks"]],
      [
        SETTINGS_FORMS.calendarFeeds,
        ["calendarFeedsEnabled", "calendarFeedsGroupBy"],
      ],
      [
        SETTINGS_FORMS.promoteChobbleTickets,
        ["chobbleCreditOnSite", "chobbleCreditInEmails"],
      ],
      [
        SETTINGS_FORMS.addressLookup,
        ["addressLookupProvider", "addressLookupApiKeyConfigured"],
      ],
      [SETTINGS_FORMS.warehouse, ["warehouseReservedReady"]],
    ] as const) {
      expect(
        form.fields.map((field) =>
          "stateField" in field ? field.stateField : field.configuredStateField,
        ),
      ).toEqual(expectedState);
    }

    expect(SETTINGS_FORMS.tax.fields[0].options.map((o) => o.value)).toEqual([
      "none",
      "add_to_total",
      "calculate_from_total",
    ]);
    expect(SETTINGS_FORMS.tax.fields[1].pattern).toBe("[0-9]+([.][0-9]{1,2})?");
    expect(SETTINGS_FORMS.theme.fields[0].options.map((o) => o.value)).toEqual([
      "light",
      "dark",
    ]);
    expect(SETTINGS_FORMS.theme.fields[1]).toMatchObject({
      kind: "checkbox",
      labelClass: "checkbox",
    });
    expect(
      SETTINGS_FORMS.calendarFeeds.fields[1].options.map((o) => o.value),
    ).toEqual(["attendees", "listings"]);
    const providerOptions = SETTINGS_FORMS.addressLookup.fields[0].options();
    expect(providerOptions[0]).toEqual({
      label: en["address_lookup.settings.provider_none"],
      value: "none",
    });
    expect(providerOptions.length).toBeGreaterThan(1);

    for (const form of [
      SETTINGS_FORMS.promoteChobbleTickets,
      SETTINGS_FORMS.warehouse,
    ]) {
      expect(form.fieldsClass).toBe("checkboxes");
      for (const field of form.fields) {
        expect(field.labelClass).toBe("checkbox");
      }
    }
    expect(SETTINGS_FORMS.appleWallet.hostOverride).toEqual({
      configuredStateField: "appleWalletConfigured",
      labelStateField: "hostAppleWalletLabel",
    });
    expect(SETTINGS_FORMS.googleWallet.hostOverride).toEqual({
      configuredStateField: "googleWalletConfigured",
      labelStateField: "hostGoogleWalletLabel",
    });
  });

  it("declares every single-field form's #shared/forms field and browser limits", () => {
    expect(SETTINGS_FORMS.businessEmail.field()).toEqual({
      autocomplete: "off",
      label: en["settings.business_email"],
      name: "businessEmail",
      placeholder: en["settings.business_email_placeholder"],
      type: "email",
    });
    expect(SETTINGS_FORMS.terms.field()).toEqual({
      label: en["settings.terms"],
      markdown: true,
      name: "termsAndConditions",
      placeholder: en["settings.terms_placeholder"],
      type: "textarea",
    });
    expect(SETTINGS_FORMS.siteFooter.field()).toEqual({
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
    expect(
      settingsFormFieldAttributes("businessEmail", "businessEmail"),
    ).toEqual({ maxlength: 250, name: "businessEmail" });
    expect(() =>
      settingsFormFieldAttributes("businessEmail", "not_a_field"),
    ).toThrow("Settings field does not exist: not_a_field");
  });
});
