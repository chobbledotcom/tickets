// effects: pure
/**
 * Shared site editor form helpers used by site, news, and reviews admin pages.
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { renderField } from "#shared/forms/rendering.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { renderedFieldsSaveForm } from "#templates/components/admin-save-forms.tsx";
import {
  SITE_PAGE_FORMS,
  type SitePageName,
  type SiteTogglePageName,
} from "#templates/fields/site.ts";

export const siteTextForm = (legend: string) =>
  renderedFieldsSaveForm(t("common.save"), legend);

/** One Site editor page's Markdown text box form, filled with the saved text.
 *  A disabled page or a read-only site draws the box disabled, with no save
 *  button. */
export const sitePageTextForm = (
  name: SitePageName,
  value: string,
  disabled = false,
): JSX.Element => {
  const { action, box, field, form } = SITE_PAGE_FORMS[name].text;
  if (disabled || isReadOnly()) {
    return <Raw html={renderField({ ...box, disabled: true }, value)} />;
  }
  return siteTextForm(box.label)(action, form.render({ [field]: value }));
};

/** One Site editor page's public-page switch. `intro` sits above the box. */
export const sitePageToggle = (
  name: SiteTogglePageName,
  enabled: boolean,
  intro?: Child,
): Child => {
  if (isReadOnly()) return null;
  const { action, field, labelKey } = SITE_PAGE_FORMS[name].toggle;
  return (
    <AdminSaveForm
      action={action}
      legend={t(labelKey)}
      submitLabel={t("common.save")}
    >
      {intro}
      <Raw
        html={renderField(
          { label: t(labelKey), name: field, type: "checkbox" },
          enabled ? "true" : undefined,
        )}
      />
    </AdminSaveForm>
  );
};
