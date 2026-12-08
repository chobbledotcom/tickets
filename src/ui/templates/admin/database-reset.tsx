// effects: pure
/**
 * Reset database shared form component and standalone demo reset page.
 * The ResetDatabaseForm component is reused in admin settings.
 */

import { t } from "#i18n";
import { Flash } from "#shared/forms/flash.tsx";
import { BackButton } from "#templates/components/actions.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import { layoutPage } from "#templates/layout-page.tsx";

/** Confirmation phrase that must be typed to reset the database */
export const RESET_DATABASE_PHRASE =
  "The site will be fully reset and all data will be lost.";

/** Error message when the confirmation phrase does not match */
export const RESET_PHRASE_MISMATCH_ERROR =
  "Confirmation phrase does not match. Please type the exact phrase to confirm reset.";

const ResetFields = (): JSX.Element => (
  <>
    <article>
      <aside>
        <p>{t("settings.advanced.database_reset.warning")}</p>
      </aside>
    </article>
    <p>{t("settings.advanced.database_reset.confirm_intro")}</p>
    <p>
      <strong>"{RESET_DATABASE_PHRASE}"</strong>
    </p>
    <label for="confirm_phrase">
      {t("settings.advanced.database_reset.confirm_label")}
    </label>
    <input
      autocomplete="off"
      id="confirm_phrase"
      name="confirmPhrase"
      required
      type="text"
    />
  </>
);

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
export const demoResetPage = (error?: string): string =>
  layoutPage(
    t("settings.advanced.database_reset.heading"),
    <>
      <Flash error={error} />
      <SaveForm action="/demo/reset" {...resetButton()}>
        <h2>{t("settings.advanced.database_reset.heading")}</h2>
        <ResetFields />
      </SaveForm>
      <p>
        <BackButton href="/admin">
          {t("settings.advanced.database_reset.back_to_login")}
        </BackButton>
      </p>
    </>,
  );
