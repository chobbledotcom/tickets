// effects: pure
/**
 * Settings forms whose page layout lives in a dedicated template, while their
 * field contract, validation, and save route still go through `SETTINGS_FORMS`.
 */

import { t } from "#i18n";
import {
  PAYMENT_PROVIDER_IDS,
  PAYMENT_PROVIDERS,
} from "#shared/payment-providers.ts";
import { definition } from "#shared/settings/definition.ts";
import {
  emailTemplateSettingsFields,
  runSheetTemplateSettingsFields,
} from "#shared/settings/fields.ts";
import {
  type CustomLayoutSettingsFormConfig,
  strictChoice,
} from "#shared/settings/form-schema.ts";

/* jscpd:ignore-start -- static data, not code */
export const CUSTOM_LAYOUT_FORM_DEFINITIONS = [
  definition({
    fields: emailTemplateSettingsFields,
    kind: "custom",
    name: "emailTemplatesAdmin",
    routeLabel: "Admin notification email template",
  }),
  definition({
    fields: emailTemplateSettingsFields,
    kind: "custom",
    name: "emailTemplatesConfirmation",
    routeLabel: "Confirmation email template",
  }),
  definition({
    fields: runSheetTemplateSettingsFields,
    kind: "custom",
    name: "logisticsRunSheet",
    routeLabel: "Logistics run sheet template",
  }),
  definition({
    fields: () =>
      [
        {
          ...strictChoice("error.invalid_payment_provider"),
          label: t("settings.payment_provider"),
          name: "paymentProvider",
          options: [
            { label: t("settings.payment_none"), value: "none" },
            ...PAYMENT_PROVIDER_IDS.map((value) => ({
              label: PAYMENT_PROVIDERS[value].label,
              value,
            })),
          ],
          type: "radio",
        },
      ] as const,
    kind: "custom",
    name: "paymentProvider",
    routeLabel: "Payment provider",
  }),
] as const satisfies readonly CustomLayoutSettingsFormConfig[];
/* jscpd:ignore-end */
