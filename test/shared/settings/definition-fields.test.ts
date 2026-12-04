/** The length guard's view of a settings form definition: each box's label,
 *  type, and cap, in page order. */

import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { settingsDefinitionFields } from "#shared/settings/definition-fields.ts";
import {
  SETTINGS_FORMS,
  settingsFormFieldAttributes,
} from "#shared/settings/forms.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages(["settings", "address-lookup", "sms"]);

/** Each guarded box's label, cap, name, and type. */
const guardFields = (
  definition: Parameters<typeof settingsDefinitionFields>[0],
) =>
  settingsDefinitionFields(definition).map(
    ({ label, maxlength, name, type }) => ({ label, maxlength, name, type }),
  );

describe("settingsDefinitionFields", () => {
  test("guards each wallet box at the cap its input kind accepts", () => {
    expect(guardFields(SETTINGS_FORMS.googleWallet)).toEqual([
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

  test("guards the SMS gateway boxes, leaving the passphrase length to the route", () => {
    expect(guardFields(SETTINGS_FORMS.smsGateway)).toEqual([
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
        type: "password",
      },
      {
        label: en["sms.settings.passphrase"],
        maxlength: 250,
        name: "smsGatewayPassphrase",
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
        type: "password",
      },
    ]);
    expect(
      settingsDefinitionFields(SETTINGS_FORMS.smsGateway).some(
        (field) => field.minlength !== undefined,
      ),
    ).toBe(false);
  });

  test("guards a masked secret, but not the dropdown beside it", () => {
    expect(guardFields(SETTINGS_FORMS.addressLookup)).toEqual([
      {
        label: en["address_lookup.settings.api_key"],
        maxlength: 250,
        name: "addressLookupApiKey",
        type: "password",
      },
    ]);
  });

  test("lists the free-text boxes a form posts", () => {
    expect(settingsDefinitionFields(SETTINGS_FORMS.theme)).toEqual([
      {
        label: en["settings.book_now_text_label"],
        name: "bookNowText",
        type: "text",
      },
    ]);
    expect(settingsDefinitionFields(SETTINGS_FORMS.tax)).toEqual([]);
    expect(settingsDefinitionFields(SETTINGS_FORMS.showPublicApi)).toEqual([]);
  });
});
