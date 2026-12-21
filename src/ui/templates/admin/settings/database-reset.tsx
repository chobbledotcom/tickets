// effects: pure
/**
 * Reset database shared form component and standalone demo reset page.
 * The ResetDatabaseForm component is reused in admin settings.
 */

import { t } from "#i18n";
import { requiredTextField } from "#shared/forms/field.ts";
import { SettingsAside } from "#templates/admin/settings/page-shell.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import { layoutPage } from "#templates/layout-page.tsx";

/** Confirmation phrase that must be typed to reset the database */
export const RESET_DATABASE_PHRASE =
  "The site will be fully reset and all data will be lost.";

/** Error message when the confirmation phrase does not match */
export const RESET_PHRASE_MISMATCH_ERROR =
  "Confirmation phrase does not match. Please type the exact phrase to confirm reset.";

export const resetConfirmationField = () => ({
  autocomplete: "off",
  id: "confirm_phrase",
  ...requiredTextField(
    "confirmPhrase",
    t("settings.advanced.database_reset.confirm_label"),
    RESET_PHRASE_MISMATCH_ERROR,
  ),
});

const ResetFields = (): JSX.Element => {
  // Never refill the confirmation box from a refused submission.
  const { label, requiredMessage: _, ...input } = resetConfirmationField();
  return (
    <>
      <SettingsAside messageKey="settings.advanced.database_reset.warning" />
      <p>{t("settings.advanced.database_reset.confirm_intro")}</p>
      <p>
        <strong>"{RESET_DATABASE_PHRASE}"</strong>
      </p>
      <label for={input.id}>{label}</label>
      <input {...input} />
    </>
  );
};

const resetButton = () => ({
  submitClass: "danger",
  submitIcon: "trash-2" as const,
  submitLabel: t("settings.advanced.database_reset.submit"),
});

export const ResetDatabaseForm = (target: {
  action: string;
  id?: string;
}): JSX.Element => (
  <AdminSaveForm
    {...target}
    {...resetButton()}
    legend={t("settings.advanced.database_reset.heading")}
  >
    <ResetFields />
  </AdminSaveForm>
);

/**
 * Demo reset standalone page - accessible without login when DEMO_MODE is enabled
 */
export const demoResetPage = (): string =>
  layoutPage(
    t("settings.advanced.database_reset.heading"),
    <SaveForm action="/demo/reset" {...resetButton()}>
      <h2>{t("settings.advanced.database_reset.heading")}</h2>
      <ResetFields />
    </SaveForm>,
  );
