/** The `#shared/forms` field list for every settings form definition: every
 *  box, choice, flag, secret, and hidden field, in page order. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { settingsDefinitionFields } from "#shared/settings/definition-fields.ts";
import type { SettingsFormConfig } from "#shared/settings/form-schema.ts";
import {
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
]);

describe("settingsDefinitionFields", () => {
  it("builds credential and wallet fields with caps, placeholders, and rows", () => {
    expect(settingsDefinitionFields(SETTINGS_FORMS.googleWallet)).toEqual([
      {
        autocomplete: "off",
        label: en["settings.advanced.google_issuer_id"],
        name: "googleWalletIssuerId",
        placeholder: "3388000000012345678",
        type: "text",
      },
      {
        autocomplete: "off",
        label: en["settings.advanced.google_service_email"],
        name: "googleWalletServiceAccountEmail",
        placeholder: "wallet@project.iam.gserviceaccount.com",
        type: "email",
      },
      {
        label: en["settings.advanced.google_service_key"],
        maxlength: 10240,
        name: "googleWalletServiceAccountKey",
        placeholder: "-----BEGIN PRIVATE KEY-----",
        rows: 4,
        secret: true,
        type: "textarea",
      },
    ]);
    expect(
      settingsFormFieldAttributes("appleWallet", "appleWalletTeamId"),
    ).toEqual({ maxlength: 250, name: "appleWalletTeamId" });
    expect(
      settingsFormFieldAttributes("appleWallet", "appleWalletWwdrCert"),
    ).toEqual({ maxlength: 10240, name: "appleWalletWwdrCert" });

    const sms = settingsDefinitionFields(SETTINGS_FORMS.smsGateway);
    expect(
      sms.map(({ name, secret, type }) => ({ name, secret, type })),
    ).toEqual([
      { name: "smsGatewayUsername", secret: undefined, type: "text" },
      { name: "smsGatewayPassword", secret: true, type: "password" },
      { name: "smsGatewayPassphrase", secret: true, type: "password" },
      { name: "smsGatewayBaseUrl", secret: undefined, type: "url" },
      { name: "smsGatewayWebhookSecret", secret: true, type: "password" },
    ]);
    expect(sms[0]).toMatchObject({
      placeholder: en["sms.settings.username_placeholder"],
    });
    expect(sms[1]).toMatchObject({
      autocomplete: "off",
      maxlength: 250,
      placeholder: en["sms.settings.password_placeholder"],
    });
    expect(sms.some((field) => field.minlength !== undefined)).toBe(false);
  });

  it("builds select, radio, checkbox, numericText, hidden, textarea, and text fields", () => {
    expect(
      settingsDefinitionFields(SETTINGS_FORMS.addressLookup),
    ).toMatchObject([
      {
        invalidMessage: en["address_lookup.settings.provider_invalid"],
        label: en["address_lookup.settings.provider"],
        name: "addressLookupProvider",
        required: true,
        requiredMessage: en["address_lookup.settings.provider_invalid"],
        type: "select",
      },
      {
        autocomplete: "off",
        maxlength: 250,
        name: "addressLookupApiKey",
        secret: true,
        type: "password",
      },
    ]);
    expect(settingsDefinitionFields(SETTINGS_FORMS.tax)).toMatchObject([
      { label: "", name: "taxMode", required: true, type: "radio" },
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
    expect(settingsDefinitionFields(SETTINGS_FORMS.theme)[1]).toEqual({
      hint: en["settings.underline_links_hint"],
      label: en["settings.underline_links"],
      labelClass: "checkbox",
      name: "underlineLinks",
      type: "checkbox",
    });
    expect(
      settingsDefinitionFields(SETTINGS_FORMS.calendarFeeds),
    ).toMatchObject([
      {
        label: en["settings.calendar_feeds_enabled"],
        name: "calendarFeedsEnabled",
        type: "checkbox",
      },
      {
        allowUnknown: true,
        label: en["settings.calendar_feeds_group_by"],
        name: "calendarFeedsGroupBy",
        type: "select",
      },
    ]);
    expect(settingsDefinitionFields(SETTINGS_FORMS.showPublicApi)).toEqual([
      {
        label: en["common.enabled"],
        labelClass: "checkbox",
        name: "showPublicApi",
        type: "checkbox",
      },
    ]);
    expect(
      settingsDefinitionFields({
        ...SETTINGS_FORMS.showPublicApi,
        copy: {
          ...SETTINGS_FORMS.showPublicApi.copy,
          labelKey: "settings.underline_links",
        },
      }),
    ).toEqual([
      {
        label: en["settings.underline_links"],
        labelClass: "checkbox",
        name: "showPublicApi",
        type: "checkbox",
      },
    ]);
    expect(settingsDefinitionFields(SETTINGS_FORMS.terms)).toEqual([
      {
        label: en["settings.terms"],
        markdown: true,
        name: "termsAndConditions",
        placeholder: en["settings.terms_placeholder"],
        type: "textarea",
      },
    ]);
    expect(settingsDefinitionFields(SETTINGS_FORMS.customCss)).toEqual([
      {
        label: en["settings.advanced.custom_css_label"],
        name: "customCss",
        placeholder: t("settings.advanced.custom_css_placeholder"),
        type: "textarea",
      },
    ]);
    expect(settingsDefinitionFields(SETTINGS_FORMS.bookingFee)).toEqual([
      {
        autocomplete: "off",
        label: en["settings.booking_fee_label"],
        max: 10,
        min: 0,
        name: "bookingFee",
        required: true,
        requiredMessage: en["error.booking_fee_range"],
        step: "0.1",
        type: "number",
      },
    ]);
    const defaultCol = configurableTableLayouts.listing.defaultTemplate;
    expect(settingsDefinitionFields(SETTINGS_FORMS.listingColumnOrder)).toEqual(
      [
        {
          autocomplete: "off",
          defaultValue: defaultCol,
          label: en["settings.column_order.label"],
          name: "columnOrder",
          placeholder: defaultCol,
          type: "text",
        },
      ],
    );
  });

  it("throws when a choice spec declares no options", () => {
    const base: SettingsFormConfig = {
      ...SETTINGS_FORMS.tax,
      fields: [
        {
          fieldName: "brokenChoice",
          invalidKey: "settings.tax_invalid",
          kind: "radios",
          options: [],
          stateField: "brokenChoice",
        },
      ],
    };
    expect(() => settingsDefinitionFields(base)).toThrow(
      "brokenChoice must define at least one option",
    );
    expect(() =>
      settingsDefinitionFields({
        ...base,
        fields: [
          {
            fieldName: "brokenSelect",
            kind: "select",
            labelKey: "settings.tax",
            options: [],
            stateField: "brokenSelect",
          },
        ],
      }),
    ).toThrow("brokenSelect must define at least one option");
  });
});
