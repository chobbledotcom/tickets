import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { ADDRESS_LOOKUP_PROVIDER_META } from "#shared/address-lookup/meta.ts";
import {
  EMAIL_PROVIDER_LABELS,
  VALID_EMAIL_PROVIDERS,
} from "#shared/email/providers.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  PAYMENT_PROVIDER_IDS,
  PAYMENT_PROVIDERS,
} from "#shared/payment-providers.ts";
import {
  SETTINGS_FORMS,
  settingsFormFieldAttributes,
  settingsFormFields,
} from "#shared/settings/forms.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages([
  "common",
  "settings",
  "address-lookup",
  "sms",
  "tickets",
]);

describe("settings form fields", () => {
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

  it("declares custom-layout forms and resolves their field attributes", () => {
    expect(SETTINGS_FORMS.email.fields()).toEqual([
      {
        invalidMessage: en["error.invalid_email_provider"],
        label: en["settings.advanced.email_provider"],
        name: "emailProvider",
        options: [
          { label: en["settings.advanced.email_none"], value: "" },
          ...VALID_EMAIL_PROVIDERS.map((value) => ({
            label: EMAIL_PROVIDER_LABELS[value],
            value,
          })),
        ],
        type: "select",
      },
      {
        label: en["settings.advanced.api_key"],
        maxlength: MAX_INPUT_LENGTH,
        name: "emailApiKey",
        secret: true,
        type: "password",
      },
      {
        label: en["settings.advanced.from_address"],
        name: "emailFromAddress",
        type: "email",
      },
    ]);
    expect(SETTINGS_FORMS.paymentProvider.fields()).toEqual([
      {
        invalidMessage: en["error.invalid_payment_provider"],
        label: en["settings.payment_provider"],
        name: "paymentProvider",
        options: [
          { label: en["settings.payment_none"], value: "none" },
          ...PAYMENT_PROVIDER_IDS.map((value) => ({
            label: PAYMENT_PROVIDERS[value].label,
            value,
          })),
        ],
        required: true,
        requiredMessage: en["error.invalid_payment_provider"],
        type: "radio",
      },
    ]);
    expect(settingsFormFields("email")).toEqual(SETTINGS_FORMS.email.fields());
    expect(settingsFormFieldAttributes("email", "emailFromAddress")).toEqual({
      maxlength: MAX_INPUT_LENGTH,
      name: "emailFromAddress",
    });
    expect(settingsFormFieldAttributes("logisticsRunSheet", "heading")).toEqual(
      {
        maxlength: MAX_TEXTAREA_LENGTH,
        name: "heading",
      },
    );
  });
});
