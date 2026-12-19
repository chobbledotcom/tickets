// effects: pure
/**
 * The advanced settings forms that store a service's credentials: the two
 * wallets and the SMS gateway. `forms.ts` adds them to the form table.
 */

import { t } from "#i18n";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type { SettingsFormConfig } from "#shared/settings/form-schema.ts";
import { SMS_PASSPHRASE_MIN_LENGTH } from "#shared/sms/e2e.ts";

const textInput = <
  const Name extends string,
  const InputType extends "email" | "text" | "url",
>(
  name: Name,
  type: InputType,
  labelKey: string,
  placeholder: string,
) =>
  ({
    autocomplete: "off",
    label: t(labelKey),
    name,
    placeholder,
    type,
  }) as const;

const secretPassword = <
  const Name extends string,
  const Configured extends string,
>(
  name: Name,
  configuredStateField: Configured,
  labelKey: string,
  placeholderKey: string,
) =>
  ({
    autocomplete: "off",
    configuredStateField,
    label: t(labelKey),
    maxlength: MAX_INPUT_LENGTH,
    name,
    placeholder: t(placeholderKey),
    secret: true,
    type: "password",
  }) as const;

const pemSecret =
  <const Configured extends string>(configuredStateField: Configured) =>
  <const Name extends string>(
    name: Name,
    labelKey: string,
    placeholder: string,
  ) =>
    ({
      configuredStateField,
      label: t(labelKey),
      maxlength: MAX_TEXTAREA_LENGTH,
      name,
      placeholder,
      rows: 4,
      secret: true,
      type: "textarea",
    }) as const;

const applePem = pemSecret("appleWalletConfigured");

/* jscpd:ignore-start -- static data, not code */
export const CREDENTIAL_FORM_DEFINITIONS = [
  {
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.advanced.google_wallet_hint",
      submitLabelKey: "settings.advanced.save_google_wallet",
      titleKey: "tickets.google_wallet",
    },
    fields: () =>
      [
        textInput(
          "googleWalletIssuerId",
          "text",
          "settings.advanced.google_issuer_id",
          "3388000000012345678",
        ),
        {
          ...textInput(
            "googleWalletServiceAccountEmail",
            "email",
            "settings.advanced.google_service_email",
            "wallet@project.iam.gserviceaccount.com",
          ),
          invalidMessage: t("error.email_format"),
        },
        pemSecret("googleWalletConfigured")(
          "googleWalletServiceAccountKey",
          "settings.advanced.google_service_key",
          "-----BEGIN PRIVATE KEY-----",
        ),
      ] as const,
    hostOverride: {
      configuredStateField: "googleWalletConfigured",
      labelStateField: "hostGoogleWalletLabel",
    },
    kind: "fields",
    name: "googleWallet",
    routeLabel: "Google Wallet",
  },
  {
    copy: {
      descriptionHtml: true,
      descriptionKey: "settings.advanced.apple_wallet_hint",
      submitLabelKey: "settings.advanced.save_apple_wallet",
      titleKey: "tickets.apple_wallet",
    },
    fields: () =>
      [
        textInput(
          "appleWalletPassTypeId",
          "text",
          "settings.advanced.apple_pass_type_id",
          "pass.com.example.tickets",
        ),
        textInput(
          "appleWalletTeamId",
          "text",
          "settings.advanced.apple_team_id",
          "ABC1234567",
        ),
        applePem(
          "appleWalletSigningCert",
          "settings.advanced.apple_signing_cert",
          "-----BEGIN CERTIFICATE-----",
        ),
        applePem(
          "appleWalletSigningKey",
          "settings.advanced.apple_signing_key",
          "-----BEGIN PRIVATE KEY-----",
        ),
        applePem(
          "appleWalletWwdrCert",
          "settings.advanced.apple_wwdr_cert",
          "-----BEGIN CERTIFICATE-----",
        ),
      ] as const,
    hostOverride: {
      configuredStateField: "appleWalletConfigured",
      labelStateField: "hostAppleWalletLabel",
    },
    kind: "fields",
    name: "appleWallet",
    routeLabel: "Apple Wallet",
  },
  {
    copy: {
      descriptionHtml: "block",
      descriptionKey: "sms.settings.description",
      footerHtmlKey: "sms.settings.webhook_note",
      submitLabelKey: "sms.settings.save",
      titleKey: "sms.settings.title",
    },
    fields: () =>
      [
        textInput(
          "smsGatewayUsername",
          "text",
          "sms.settings.username",
          t("sms.settings.username_placeholder"),
        ),
        secretPassword(
          "smsGatewayPassword",
          "smsGatewayPasswordConfigured",
          "sms.settings.password",
          "sms.settings.password_placeholder",
        ),
        {
          ...secretPassword(
            "smsGatewayPassphrase",
            "smsGatewayPassphraseConfigured",
            "sms.settings.passphrase",
            "sms.settings.passphrase_placeholder",
          ),
          hintHtml: t("sms.settings.passphrase_help"),
          minlength: SMS_PASSPHRASE_MIN_LENGTH,
        },
        textInput(
          "smsGatewayBaseUrl",
          "url",
          "sms.settings.base_url",
          t("sms.settings.base_url_placeholder"),
        ),
        secretPassword(
          "smsGatewayWebhookSecret",
          "smsGatewayWebhookConfigured",
          "sms.settings.webhook_secret",
          "sms.settings.webhook_secret_placeholder",
        ),
      ] as const,
    kind: "fields",
    name: "smsGateway",
    routeLabel: "SMS gateway settings",
  },
] as const satisfies readonly SettingsFormConfig[];
/* jscpd:ignore-end */
