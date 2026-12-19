// effects: pure
/**
 * Declarative form schemas for the owner Privacy page routes: orphan cleanup,
 * GDPR contact erasure, and provider refund case resolution.
 */

import { mapValues } from "@std/collections/map-values";
import type { ContactChannel } from "#db/contact-preferences.ts";
import type { ProviderRefundOwnerChoice } from "#db/provider-refund-case-resolution.ts";
import { t } from "#i18n";
import type { ChoiceOption } from "#shared/choice.ts";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import {
  hiddenField,
  requireChoiceOptions,
  requiredPositiveIntField,
  requiredTextField,
} from "#shared/forms/field.ts";
import { ORPHAN_RETENTION_OPTIONS } from "#shared/orphan-retention.ts";

const strictSelect = <Name extends string, Value extends string>(
  name: Name,
  label: string,
  choices: readonly ChoiceOption<Value>[],
  message: string,
) =>
  ({
    invalidMessage: message,
    label,
    name,
    options: requireChoiceOptions(
      label,
      choices.map(({ labelKey, value }) => ({ label: t(labelKey), value })),
    ),
    required: true,
    requiredMessage: message,
    type: "select",
  }) as const;

export const PURGE_ACTION = "purge";

/** Orphaned-attendee retention and auto-purge form. */
export const getPrivacyOrphansForm = defineFieldsForm(
  () =>
    [
      strictSelect(
        "retention",
        t("privacy.orphans.retention_label"),
        ORPHAN_RETENTION_OPTIONS,
        t("privacy.orphans.error_retention"),
      ),
      {
        checkedValues: ["true", "1"] as const,
        hint: t("privacy.orphans.auto_hint"),
        label: t("privacy.orphans.auto_label"),
        labelClass: "checkbox",
        name: "autoPurge",
        type: "checkbox",
      },
      hiddenField("action"),
    ] as const,
);

const CONTACT_OPTIONS = Object.values(
  mapValues(
    {
      email: "privacy.erase.type_email",
      sms: "privacy.erase.type_phone",
    } satisfies Record<ContactChannel, string>,
    (labelKey, value) => ({ labelKey, value }),
  ),
);

export const REFUND_CHECK = "check_again";
export const REFUND_RECORDED = "money_recorded";

export const REFUND_OWNER_CHOICES = {
  [REFUND_RECORDED]: {
    label: "privacy.refunds.recorded_choice",
    log: "privacy.refunds.log_money_recorded",
  },
  provider_confirmed_not_sent: {
    label: "privacy.refunds.choice_not_sent",
    log: "privacy.refunds.log_not_sent",
  },
  provider_confirmed_returned: {
    label: "privacy.refunds.choice_returned",
    log: "privacy.refunds.log_returned",
  },
} as const satisfies Record<
  ProviderRefundOwnerChoice,
  { label: string; log: string }
>;

/** GDPR contact erasure form: identifier plus channel choice. */
export const getPrivacyEraseForm = defineFieldsForm(
  () =>
    [
      {
        ...requiredTextField(
          "identifier",
          t("privacy.erase.identifier_label"),
          t("privacy.erase.error_identifier"),
        ),
        hint: t("privacy.erase.identifier_hint"),
        lookup: true,
      },
      strictSelect(
        "contactType",
        t("privacy.erase.type_label"),
        CONTACT_OPTIONS,
        t("privacy.erase.error_type"),
      ),
    ] as const,
);

/** Provider refund case resolution form: revision plus owner action choice. */
export const getPrivacyRefundCaseForm = defineFieldsForm(() => {
  const choiceError = t("privacy.refunds.error_choice");
  const answers = mapValues(REFUND_OWNER_CHOICES, ({ label }, value) => ({
    label: t(label),
    value,
  }));
  return [
    requiredPositiveIntField("revision", choiceError),
    {
      answers,
      invalidMessage: choiceError,
      label: t("privacy.refunds.choice_legend"),
      name: "choice",
      options: [
        { label: t("privacy.refunds.check_again"), value: REFUND_CHECK },
        ...Object.values(answers),
      ],
      required: true,
      requiredMessage: choiceError,
      type: "radio",
    },
  ] as const;
});
