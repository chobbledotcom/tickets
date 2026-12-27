// effects: pure
import { t } from "#i18n";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import { requireChoiceOptions } from "#shared/forms/field.ts";
import { ORPHAN_RETENTION_OPTIONS } from "#shared/orphan-retention.ts";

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
