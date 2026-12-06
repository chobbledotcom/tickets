// effects: pure
import { MAX_EMAIL_TEMPLATE_LENGTH } from "#db/settings/constants.ts";
import { t } from "#i18n";
import { effectiveMaxLength, type Field } from "#shared/forms/field.ts";
import { MAX_INPUT_LENGTH, MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import type { SettingsEndpointName } from "#shared/settings/endpoints.ts";
import {
  getSquareWebhookFields,
  getStripeKeyFields,
  squareAccessTokenFields,
  sumupFields,
} from "#templates/fields/admin.ts";

const text = (
  name: string,
  label: string,
  type: "text" | "email" = "text",
): Field => ({ label: t(label), name, type });
const secret = (name: string, label: string): Field => ({
  label: t(label),
  maxlength: MAX_INPUT_LENGTH,
  name,
  type: "password",
});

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
  email: () => [
    secret("emailApiKey", "settings.advanced.api_key"),
    text("emailFromAddress", "settings.advanced.from_address", "email"),
  ],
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
