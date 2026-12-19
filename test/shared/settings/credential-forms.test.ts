import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { CREDENTIAL_FORM_DEFINITIONS } from "#shared/settings/credential-forms.ts";
import { SMS_PASSPHRASE_MIN_LENGTH } from "#shared/sms/e2e.ts";
import { allEnglishMessages } from "#test-utils/i18n.ts";

const en = await allEnglishMessages(["settings", "sms", "tickets"]);

describe("CREDENTIAL_FORM_DEFINITIONS", () => {
  const [googleWallet, appleWallet, smsGateway] = CREDENTIAL_FORM_DEFINITIONS;

  it("declares Google Wallet fields and host override", () => {
    expect({
      copy: googleWallet.copy,
      hostOverride: googleWallet.hostOverride,
      routeLabel: googleWallet.routeLabel,
    }).toEqual({
      copy: {
        descriptionHtml: true,
        descriptionKey: "settings.advanced.google_wallet_hint",
        submitLabelKey: "settings.advanced.save_google_wallet",
        titleKey: "tickets.google_wallet",
      },
      hostOverride: {
        configuredStateField: "googleWalletConfigured",
        labelStateField: "hostGoogleWalletLabel",
      },
      routeLabel: "Google Wallet",
    });
    expect(googleWallet.fields()).toEqual([
      {
        autocomplete: "off",
        label: en["settings.advanced.google_issuer_id"],
        name: "googleWalletIssuerId",
        placeholder: "3388000000012345678",
        type: "text",
      },
      {
        autocomplete: "off",
        invalidMessage: en["error.email_format"],
        label: en["settings.advanced.google_service_email"],
        name: "googleWalletServiceAccountEmail",
        placeholder: "wallet@project.iam.gserviceaccount.com",
        type: "email",
      },
      {
        configuredStateField: "googleWalletConfigured",
        label: en["settings.advanced.google_service_key"],
        maxlength: MAX_TEXTAREA_LENGTH,
        name: "googleWalletServiceAccountKey",
        placeholder: "-----BEGIN PRIVATE KEY-----",
        rows: 4,
        secret: true,
        type: "textarea",
      },
    ]);
  });

  it("declares Apple Wallet fields and host override", () => {
    expect({
      copy: appleWallet.copy,
      hostOverride: appleWallet.hostOverride,
      routeLabel: appleWallet.routeLabel,
    }).toEqual({
      copy: {
        descriptionHtml: true,
        descriptionKey: "settings.advanced.apple_wallet_hint",
        submitLabelKey: "settings.advanced.save_apple_wallet",
        titleKey: "tickets.apple_wallet",
      },
      hostOverride: {
        configuredStateField: "appleWalletConfigured",
        labelStateField: "hostAppleWalletLabel",
      },
      routeLabel: "Apple Wallet",
    });
    expect(appleWallet.fields()).toEqual([
      {
        autocomplete: "off",
        label: en["settings.advanced.apple_pass_type_id"],
        name: "appleWalletPassTypeId",
        placeholder: "pass.com.example.tickets",
        type: "text",
      },
      {
        autocomplete: "off",
        label: en["settings.advanced.apple_team_id"],
        name: "appleWalletTeamId",
        placeholder: "ABC1234567",
        type: "text",
      },
      {
        configuredStateField: "appleWalletConfigured",
        label: en["settings.advanced.apple_signing_cert"],
        maxlength: MAX_TEXTAREA_LENGTH,
        name: "appleWalletSigningCert",
        placeholder: "-----BEGIN CERTIFICATE-----",
        rows: 4,
        secret: true,
        type: "textarea",
      },
      {
        configuredStateField: "appleWalletConfigured",
        label: en["settings.advanced.apple_signing_key"],
        maxlength: MAX_TEXTAREA_LENGTH,
        name: "appleWalletSigningKey",
        placeholder: "-----BEGIN PRIVATE KEY-----",
        rows: 4,
        secret: true,
        type: "textarea",
      },
      {
        configuredStateField: "appleWalletConfigured",
        label: en["settings.advanced.apple_wwdr_cert"],
        maxlength: MAX_TEXTAREA_LENGTH,
        name: "appleWalletWwdrCert",
        placeholder: "-----BEGIN CERTIFICATE-----",
        rows: 4,
        secret: true,
        type: "textarea",
      },
    ]);
  });

  it("declares SMS gateway inputs, secrets, and passphrase constraints", () => {
    expect({
      copy: smsGateway.copy,
      routeLabel: smsGateway.routeLabel,
    }).toEqual({
      copy: {
        descriptionHtml: "block",
        descriptionKey: "sms.settings.description",
        footerHtmlKey: "sms.settings.webhook_note",
        submitLabelKey: "sms.settings.save",
        titleKey: "sms.settings.title",
      },
      routeLabel: "SMS gateway settings",
    });
    expect(smsGateway.fields()).toEqual([
      {
        autocomplete: "off",
        label: en["sms.settings.username"],
        name: "smsGatewayUsername",
        placeholder: en["sms.settings.username_placeholder"],
        type: "text",
      },
      {
        autocomplete: "off",
        configuredStateField: "smsGatewayPasswordConfigured",
        label: en["sms.settings.password"],
        maxlength: MAX_INPUT_LENGTH,
        name: "smsGatewayPassword",
        placeholder: en["sms.settings.password_placeholder"],
        secret: true,
        type: "password",
      },
      {
        autocomplete: "off",
        configuredStateField: "smsGatewayPassphraseConfigured",
        hintHtml: en["sms.settings.passphrase_help"],
        label: en["sms.settings.passphrase"],
        maxlength: MAX_INPUT_LENGTH,
        minlength: SMS_PASSPHRASE_MIN_LENGTH,
        name: "smsGatewayPassphrase",
        placeholder: en["sms.settings.passphrase_placeholder"],
        secret: true,
        type: "password",
      },
      {
        autocomplete: "off",
        label: en["sms.settings.base_url"],
        name: "smsGatewayBaseUrl",
        placeholder: en["sms.settings.base_url_placeholder"],
        type: "url",
      },
      {
        autocomplete: "off",
        configuredStateField: "smsGatewayWebhookConfigured",
        label: en["sms.settings.webhook_secret"],
        maxlength: MAX_INPUT_LENGTH,
        name: "smsGatewayWebhookSecret",
        placeholder: en["sms.settings.webhook_secret_placeholder"],
        secret: true,
        type: "password",
      },
    ]);
  });
});
