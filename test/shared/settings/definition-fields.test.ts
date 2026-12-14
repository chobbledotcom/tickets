/** The `#shared/forms` field list and form parser for every settings form
 *  definition: every box, choice, flag, secret, and hidden field, in page order. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { FormParams } from "#shared/form-data.ts";
import {
  parseSettingsDefinition,
  settingsDefinitionFields,
} from "#shared/settings/definition-fields.ts";
import type { SettingsFormConfig } from "#shared/settings/form-schema.ts";
import {
  SETTINGS_FORMS,
  settingsFormFieldAttributes,
} from "#shared/settings/forms.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages([
  "common",
  "settings",
  "address-lookup",
  "sms",
]);

/** Each field's label, cap, name, type, and secret/raw flags. */
const fieldSummary = (definition: SettingsFormConfig) =>
  settingsDefinitionFields(definition).map(
    ({ label, maxlength, name, raw, secret, type }) => ({
      label,
      maxlength,
      name,
      ...(raw ? { raw } : {}),
      ...(secret ? { secret } : {}),
      type,
    }),
  );

describe("settingsDefinitionFields", () => {
  it("builds wallet fields at the caps each input kind accepts", () => {
    expect(fieldSummary(SETTINGS_FORMS.googleWallet)).toEqual([
      {
        label: en["settings.advanced.google_issuer_id"],
        maxlength: undefined,
        name: "googleWalletIssuerId",
        type: "text",
      },
      {
        label: en["settings.advanced.google_service_email"],
        maxlength: undefined,
        name: "googleWalletServiceAccountEmail",
        type: "email",
      },
      {
        label: en["settings.advanced.google_service_key"],
        maxlength: 10240,
        name: "googleWalletServiceAccountKey",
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
  });

  it("builds the SMS gateway fields, leaving passphrase min-length to the route", () => {
    expect(fieldSummary(SETTINGS_FORMS.smsGateway)).toEqual([
      {
        label: en["sms.settings.username"],
        maxlength: undefined,
        name: "smsGatewayUsername",
        type: "text",
      },
      {
        label: en["sms.settings.password"],
        maxlength: 250,
        name: "smsGatewayPassword",
        secret: true,
        type: "password",
      },
      {
        label: en["sms.settings.passphrase"],
        maxlength: 250,
        name: "smsGatewayPassphrase",
        secret: true,
        type: "password",
      },
      {
        label: en["sms.settings.base_url"],
        maxlength: undefined,
        name: "smsGatewayBaseUrl",
        type: "url",
      },
      {
        label: en["sms.settings.webhook_secret"],
        maxlength: 250,
        name: "smsGatewayWebhookSecret",
        secret: true,
        type: "password",
      },
    ]);
    expect(
      settingsDefinitionFields(SETTINGS_FORMS.smsGateway).some(
        (field) => field.minlength !== undefined,
      ),
    ).toBe(false);
  });

  it("builds strict select and masked secret fields for address lookup", () => {
    const fields = settingsDefinitionFields(SETTINGS_FORMS.addressLookup);
    expect(fields.map(({ name, type }) => ({ name, type }))).toEqual([
      { name: "addressLookupProvider", type: "select" },
      { name: "addressLookupApiKey", type: "password" },
    ]);
    expect(fields[0]).toMatchObject({
      invalidMessage: en["address_lookup.settings.provider_invalid"],
      label: en["address_lookup.settings.provider"],
      required: true,
      requiredMessage: en["address_lookup.settings.provider_invalid"],
    });
    expect(fields[1]).toMatchObject({
      maxlength: 250,
      secret: true,
    });
  });

  it("builds radios, raw numeric text, hidden, checkbox, and lenient select fields", () => {
    expect(fieldSummary(SETTINGS_FORMS.tax)).toEqual([
      { label: "", maxlength: undefined, name: "taxMode", type: "radio" },
      {
        label: en["settings.tax_rate"],
        maxlength: undefined,
        name: "taxRate",
        raw: true,
        type: "text",
      },
      { label: "", maxlength: undefined, name: "expectedTax", type: "hidden" },
    ]);
    expect(fieldSummary(SETTINGS_FORMS.theme)).toEqual([
      { label: "", maxlength: undefined, name: "theme", type: "radio" },
      {
        label: en["settings.underline_links"],
        maxlength: undefined,
        name: "underlineLinks",
        type: "checkbox",
      },
    ]);
    expect(
      settingsDefinitionFields(SETTINGS_FORMS.calendarFeeds)[1],
    ).toMatchObject({
      allowUnknown: true,
      label: en["settings.calendar_feeds_group_by"],
      name: "calendarFeedsGroupBy",
      type: "select",
    });
    expect(fieldSummary(SETTINGS_FORMS.showPublicApi)).toEqual([
      {
        label: en["common.enabled"],
        maxlength: undefined,
        name: "showPublicApi",
        type: "checkbox",
      },
    ]);
    expect(
      fieldSummary({
        ...SETTINGS_FORMS.showPublicApi,
        copy: {
          ...SETTINGS_FORMS.showPublicApi.copy,
          labelKey: "settings.underline_links",
        },
      }),
    ).toEqual([
      {
        label: en["settings.underline_links"],
        maxlength: undefined,
        name: "showPublicApi",
        type: "checkbox",
      },
    ]);
  });

  it("carries markdown flag on markdown textareas and bounds/messages on booking fee", () => {
    expect(settingsDefinitionFields(SETTINGS_FORMS.terms)).toEqual([
      {
        label: en["settings.terms"],
        markdown: true,
        name: "termsAndConditions",
        type: "textarea",
      },
    ]);
    expect(settingsDefinitionFields(SETTINGS_FORMS.customCss)).toEqual([
      {
        label: en["settings.advanced.custom_css_label"],
        name: "customCss",
        type: "textarea",
      },
    ]);
    expect(settingsDefinitionFields(SETTINGS_FORMS.bookingFee)).toEqual([
      {
        label: en["settings.booking_fee_label"],
        max: 10,
        min: 0,
        name: "bookingFee",
        required: true,
        requiredMessage: en["error.booking_fee_range"],
        type: "number",
      },
    ]);
  });

  it("throws when a choice spec declares no options", () => {
    const emptyRadio: SettingsFormConfig = {
      copy: {
        descriptionKey: "settings.tax_hint",
        submitLabelKey: "settings.save_tax",
        titleKey: "settings.tax",
      },
      fields: [
        {
          fieldName: "brokenChoice",
          invalidKey: "settings.tax_invalid",
          kind: "radios",
          options: [],
          stateField: "brokenChoice",
        },
      ],
      kind: "fields",
      name: "tax",
      routeLabel: "Tax",
    };
    const emptySelect: SettingsFormConfig = {
      ...emptyRadio,
      fields: [
        {
          fieldName: "brokenSelect",
          kind: "select",
          labelKey: "settings.tax",
          options: [],
          stateField: "brokenSelect",
        },
      ],
    };
    expect(() => settingsDefinitionFields(emptyRadio)).toThrow(
      "brokenChoice must define at least one option",
    );
    expect(() => settingsDefinitionFields(emptySelect)).toThrow(
      "brokenSelect must define at least one option",
    );
  });
});

describe("parseSettingsDefinition", () => {
  it("parses boolean, number, markdown textarea, and multi-field forms", () => {
    expect(
      parseSettingsDefinition(
        SETTINGS_FORMS.showPublicApi,
        new FormParams({ showPublicApi: "true" }),
      ),
    ).toEqual({ valid: true, values: true });

    expect(
      parseSettingsDefinition(
        SETTINGS_FORMS.bookingFee,
        new FormParams({ bookingFee: "2.5" }),
      ),
    ).toEqual({ valid: true, values: 2.5 });

    expect(
      parseSettingsDefinition(
        SETTINGS_FORMS.terms,
        new FormParams({ termsAndConditions: "\n    indented\n\n" }),
      ),
    ).toEqual({ valid: true, values: "    indented" });

    expect(
      parseSettingsDefinition(
        SETTINGS_FORMS.addressLookup,
        new FormParams({
          addressLookupApiKey: MASK_SENTINEL,
          addressLookupProvider: "none",
        }),
      ),
    ).toEqual({
      valid: true,
      values: {
        addressLookupApiKey: { action: "unchanged" },
        addressLookupProvider: "none",
      },
    });
  });

  it("returns field validation errors verbatim", () => {
    expect(
      parseSettingsDefinition(
        SETTINGS_FORMS.bookingFee,
        new FormParams({ bookingFee: "" }),
      ),
    ).toEqual({ error: en["error.booking_fee_range"], valid: false });

    expect(
      parseSettingsDefinition(
        SETTINGS_FORMS.theme,
        new FormParams({ theme: "neon" }),
      ),
    ).toEqual({ error: en["error.invalid_theme"], valid: false });

    expect(
      parseSettingsDefinition(SETTINGS_FORMS.theme, new FormParams({})),
    ).toEqual({ error: en["error.invalid_theme"], valid: false });
  });
});
