// effects: pure
import { mapValues } from "@std/collections/map-values";
import { t } from "#i18n";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import { requireChoiceOptions } from "#shared/forms/field.ts";
import { ORPHAN_RETENTION_OPTIONS } from "#shared/orphan-retention.ts";
import {
  REFUND_CHECK,
  REFUND_OWNER_CHOICES,
} from "#shared/provider-refunds/choices.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

export const PURGE_ACTION = "purge";

export const getPrivacyOrphansForm = defineFieldsForm(() => {
  const label = t("privacy.orphans.retention_label");
  const chooseAge = t("privacy.orphans.error_retention");
  return [
    {
      invalidMessage: chooseAge,
      label,
      name: "retention",
      options: requireChoiceOptions(
        label,
        ORPHAN_RETENTION_OPTIONS.map(({ labelKey, value }) => ({
          label: t(labelKey),
          value,
        })),
      ),
      required: true,
      requiredMessage: chooseAge,
      type: "select",
    },
    {
      checkedByPresence: true,
      hint: t("privacy.orphans.auto_hint"),
      label: t("privacy.orphans.auto_label"),
      labelClass: "checkbox",
      name: "autoPurge",
      type: "checkbox",
    },
    { label: "", name: "action", type: "hidden" },
  ] as const;
});

/** Provider refund case resolution form: revision plus owner action choice. */
export const getPrivacyRefundCaseForm = defineFieldsForm(() => {
  const choiceError = t("privacy.refunds.error_choice");
  const answers = mapValues(REFUND_OWNER_CHOICES, ({ label }, value) => ({
    label: t(label),
    value,
  }));
  return [
    {
      invalidMessage: choiceError,
      label: "",
      name: "revision",
      parse: parsePositiveInt,
      required: true,
      requiredMessage: choiceError,
      type: "hidden",
    },
    {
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
