// effects: pure
import { MAX_EMAIL_TEMPLATE_LENGTH } from "#db/settings/constants.ts";
import { t } from "#i18n";
import {
  type EmailProvider,
  VALID_EMAIL_PROVIDERS,
} from "#shared/email-providers.ts";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import {
  type ChoiceOptions,
  effectiveMaxLength,
  type Field,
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

const text = (name: string, label: string): Field => ({
  label: t(label),
  name,
  type: "text",
});

const [FIRST_EMAIL_PROVIDER, ...REST_EMAIL_PROVIDERS] = VALID_EMAIL_PROVIDERS;
const EMAIL_PROVIDER_OPTIONS: ChoiceOptions<EmailProvider> = [
  { label: FIRST_EMAIL_PROVIDER, value: FIRST_EMAIL_PROVIDER },
  ...REST_EMAIL_PROVIDERS.map((value) => ({ label: value, value })),
];

const emailSettingsFields = () =>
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
    {
      label: t("settings.advanced.from_address"),
      name: "emailFromAddress",
      type: "text",
    },
  ] as const satisfies readonly Field[];

export const getEmailSettingsForm = defineFieldsForm(
  emailSettingsFields,
  ({ emailFromAddress, emailProvider }) =>
    emailProvider !== null &&
    emailFromAddress !== "" &&
    !isValidEmail(emailFromAddress)
      ? t("error.from_address_format")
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
  email: emailSettingsFields,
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
