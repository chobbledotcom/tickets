// effects: pure
import { MAX_EMAIL_TEMPLATE_LENGTH } from "#db/settings/constants.ts";
import { t } from "#i18n";
import { VALID_EMAIL_PROVIDERS } from "#shared/email-providers.ts";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import {
  effectiveMaxLength,
  type Field,
  valueOptions,
} from "#shared/forms/field.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type { SettingsEndpointName } from "#shared/settings/endpoints.ts";
import { isValidEmail } from "#shared/validation/email.ts";
import {
  getSquareWebhookFields,
  getStripeKeyFields,
  squareAccessTokenFields,
  sumupFields,
} from "#templates/fields/admin.ts";

const text = <const TName extends string>(name: TName, label: string) =>
  ({ label: t(label), name, type: "text" }) as const;

const EMAIL_PROVIDER_OPTIONS = valueOptions(VALID_EMAIL_PROVIDERS);

export const getEmailSettingsForm = defineFieldsForm(
  () =>
    [
      {
        invalidMessage: t("error.invalid_email_provider"),
        label: t("settings.advanced.email_provider"),
        name: "emailProvider",
        options: EMAIL_PROVIDER_OPTIONS,
        type: "select",
      },
      {
        label: t("settings.advanced.api_key"),
        maxlength: MAX_INPUT_LENGTH,
        name: "emailApiKey",
        secret: true,
        type: "password",
      },
      text("emailFromAddress", "settings.advanced.from_address"),
    ] as const satisfies readonly Field[],
  ({ emailFromAddress, emailProvider }) =>
    emailProvider !== null &&
    emailFromAddress !== "" &&
    !isValidEmail(emailFromAddress)
      ? t("fields.validation.email")
      : null,
);

/** The run sheet's two templates: the day heading and the day body. */
export const runSheetTemplateSettingsFields = (): readonly Field[] => [
  {
    label: t("settings.run_sheet.heading"),
    maxlength: MAX_TEXTAREA_LENGTH,
    name: "heading",
    type: "textarea",
  },
  {
    label: t("settings.run_sheet.body"),
    maxlength: MAX_TEXTAREA_LENGTH,
    name: "body",
    type: "textarea",
  },
];

export const emailTemplateSettingsFields = (): readonly Field[] => [
  text("subject", "settings.advanced.subject"),
  ...(["html", "text"] as const).map(
    (name): Field => ({
      label: t(
        name === "html"
          ? "settings.advanced.html_body"
          : "settings.advanced.plain_text_body",
      ),
      maxlength: MAX_EMAIL_TEMPLATE_LENGTH,
      name,
      type: "textarea",
    }),
  ),
];

/** Custom settings layouts use the same fields as their POST routes. The
 *  table forms in `forms.ts` declare their own fields. */
export const CUSTOM_SETTINGS_FIELDS: {
  readonly [Name in SettingsEndpointName]?: () => readonly Field[];
} = {
  customDomain: () => [text("customDomain", "settings.advanced.domain_label")],
  email: () => getEmailSettingsForm().fields,
  emailTemplatesAdmin: emailTemplateSettingsFields,
  emailTemplatesConfirmation: emailTemplateSettingsFields,
  hostSubdomain: () => [
    text("subdomain", "settings.subdomain.subdomain_label"),
  ],
  logisticsRunSheet: runSheetTemplateSettingsFields,
  square: squareAccessTokenFields,
  squareWebhook: getSquareWebhookFields,
  stripe: getStripeKeyFields,
  sumup: sumupFields,
};

export const settingsFieldAttributes = (
  fields: readonly Field[],
  name: string,
): { name: string; maxlength: number | undefined } => {
  const field = fields.find((field) => field.name === name);
  if (!field) throw new Error(`Settings field does not exist: ${name}`);
  return { maxlength: effectiveMaxLength(field), name };
};
