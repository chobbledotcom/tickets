// effects: pure
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { settingsFormTarget } from "#shared/settings/endpoints.ts";
import type { SuperuserState } from "#shared/superuser.ts";
import { WritableOnly } from "#templates/admin/writable-only.tsx";
import { SaveButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import type { SuperuserChoice } from "#types";

/** A radio-label option for the superuser choice. `checkedValue` is the
 *  SuperuserChoice that marks this option checked. Note the radio's submitted
 *  value ("enable-superuser") differs from the stored choice ("enabled"), so
 *  they are passed separately. */
const superuserChoiceOption = (
  choice: SuperuserChoice,
  checkedValue: SuperuserChoice,
  value: string,
  label: Child,
): JSX.Element => (
  <label class="radio-label">
    <input
      checked={choice === checkedValue}
      name="superuserChoice"
      required
      type="radio"
      value={value}
    />
    <span>{label}</span>
  </label>
);

export const SuperuserForm = (s: {
  superuser: SuperuserState;
}): JSX.Element | null => {
  const { superuser } = s;
  if (!superuser.available) {
    return null;
  }

  const disabled = superuser.activated;

  return (
    <AdminPostForm
      legend={t("settings.superuser.heading")}
      {...settingsFormTarget("superuser")}
    >
      {disabled ? (
        <p>
          <Raw
            html={t("settings.superuser.activated", {
              username: escapeHtml(superuser.username),
            })}
          />
        </p>
      ) : (
        <>
          <p>{t("settings.superuser.intro")}</p>
          {superuserChoiceOption(
            superuser.choice,
            "self-managed",
            "self-managed",
            t("settings.superuser.self_managed"),
          )}
          {superuserChoiceOption(
            superuser.choice,
            "enabled",
            "enable-superuser",
            t("settings.superuser.enable_super", { email: superuser.email }),
          )}
          <WritableOnly>{SaveButton()}</WritableOnly>
        </>
      )}
    </AdminPostForm>
  );
};
