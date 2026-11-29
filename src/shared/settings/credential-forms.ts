/**
 * The advanced settings forms that store a service's credentials: the two
 * wallets and the SMS gateway. `forms.ts` adds them to the form table.
 */

import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import type { SettingsFormConfig } from "#shared/settings/form-schema.ts";
import { SMS_PASSPHRASE_MIN_LENGTH } from "#shared/sms/e2e.ts";

/* jscpd:ignore-start -- static data, not code */
export const CREDENTIAL_FORM_DEFINITIONS = [
  {
    action: "/admin/settings/google-wallet",
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.advanced.google_wallet_hint",
      submitLabelKey: "settings.advanced.save_google_wallet",
      titleKey: "tickets.google_wallet",
    },
    fields: [
      {
        fieldName: "googleWalletIssuerId",
        inputType: "text",
        kind: "input",
        labelKey: "settings.advanced.google_issuer_id",
        placeholder: "3388000000012345678",
        stateField: "googleWalletIssuerId",
      },
      {
        fieldName: "googleWalletServiceAccountEmail",
        inputType: "email",
        kind: "input",
        labelKey: "settings.advanced.google_service_email",
        placeholder: "wallet@project.iam.gserviceaccount.com",
        stateField: "googleWalletServiceAccountEmail",
      },
      {
        configuredStateField: "googleWalletConfigured",
        fieldName: "googleWalletServiceAccountKey",
        kind: "secretTextarea",
        labelKey: "settings.advanced.google_service_key",
        placeholder: "-----BEGIN PRIVATE KEY-----",
      },
    ],
    formId: "settings-google-wallet",
    hostOverride: {
      configuredStateField: "googleWalletConfigured",
      labelStateField: "hostGoogleWalletLabel",
    },
    kind: "fields",
    name: "googleWallet",
    page: "advanced",
    routeLabel: "Google Wallet",
  },
  {
    action: "/admin/settings/apple-wallet",
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.advanced.apple_wallet_hint",
      submitLabelKey: "settings.advanced.save_apple_wallet",
      titleKey: "tickets.apple_wallet",
    },
    fields: [
      {
        fieldName: "appleWalletPassTypeId",
        inputType: "text",
        kind: "input",
        labelKey: "settings.advanced.apple_pass_type_id",
        placeholder: "pass.com.example.tickets",
        stateField: "appleWalletPassTypeId",
      },
      {
        fieldName: "appleWalletTeamId",
        inputType: "text",
        kind: "input",
        labelKey: "settings.advanced.apple_team_id",
        placeholder: "ABC1234567",
        stateField: "appleWalletTeamId",
      },
      {
        configuredStateField: "appleWalletConfigured",
        fieldName: "appleWalletSigningCert",
        kind: "secretTextarea",
        labelKey: "settings.advanced.apple_signing_cert",
        placeholder: "-----BEGIN CERTIFICATE-----",
      },
      {
        configuredStateField: "appleWalletConfigured",
        fieldName: "appleWalletSigningKey",
        kind: "secretTextarea",
        labelKey: "settings.advanced.apple_signing_key",
        placeholder: "-----BEGIN PRIVATE KEY-----",
      },
      {
        configuredStateField: "appleWalletConfigured",
        fieldName: "appleWalletWwdrCert",
        kind: "secretTextarea",
        labelKey: "settings.advanced.apple_wwdr_cert",
        placeholder: "-----BEGIN CERTIFICATE-----",
      },
    ],
    formId: "settings-apple-wallet",
    hostOverride: {
      configuredStateField: "appleWalletConfigured",
      labelStateField: "hostAppleWalletLabel",
    },
    kind: "fields",
    name: "appleWallet",
    page: "advanced",
    routeLabel: "Apple Wallet",
  },
  {
    action: "/admin/settings/sms-gateway",
    copy: {
      descriptionHtml: "block",
      descriptionKey: "sms.settings.description",
      footerHtmlKey: "sms.settings.webhook_note",
      submitLabelKey: "sms.settings.save",
      titleKey: "sms.settings.title",
    },
    fields: [
      {
        fieldName: "smsGatewayUsername",
        inputType: "text",
        kind: "input",
        labelKey: "sms.settings.username",
        placeholderKey: "sms.settings.username_placeholder",
        stateField: "smsGatewayUsername",
      },
      {
        configuredStateField: "smsGatewayPasswordConfigured",
        fieldName: "smsGatewayPassword",
        kind: "secret",
        labelKey: "sms.settings.password",
        maxlength: MAX_INPUT_LENGTH,
        placeholderKey: "sms.settings.password_placeholder",
      },
      {
        configuredStateField: "smsGatewayPassphraseConfigured",
        fieldName: "smsGatewayPassphrase",
        helpHtmlKey: "sms.settings.passphrase_help",
        kind: "passphrase",
        labelKey: "sms.settings.passphrase",
        maxlength: MAX_INPUT_LENGTH,
        minlength: SMS_PASSPHRASE_MIN_LENGTH,
        placeholderKey: "sms.settings.passphrase_placeholder",
      },
      {
        fieldName: "smsGatewayBaseUrl",
        inputType: "url",
        kind: "input",
        labelKey: "sms.settings.base_url",
        placeholderKey: "sms.settings.base_url_placeholder",
        stateField: "smsGatewayBaseUrl",
      },
      {
        configuredStateField: "smsGatewayWebhookConfigured",
        fieldName: "smsGatewayWebhookSecret",
        kind: "secret",
        labelKey: "sms.settings.webhook_secret",
        maxlength: MAX_INPUT_LENGTH,
        placeholderKey: "sms.settings.webhook_secret_placeholder",
      },
    ],
    formId: "settings-sms-gateway",
    kind: "fields",
    name: "smsGateway",
    page: "advanced",
    routeLabel: "SMS gateway",
  },
] as const satisfies readonly SettingsFormConfig[];
/* jscpd:ignore-end */
