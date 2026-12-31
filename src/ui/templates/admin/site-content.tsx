// effects: pure
/**
 * Shared template blocks for the Site tab's content editors (Pages, News):
 * the pre-filled edit form.
 */

import { t } from "#i18n";
import type { SubmittedValueProps } from "#shared/forms/data.ts";
import type { Field } from "#shared/forms/field.ts";
import { entityToFieldValues, type FieldValues } from "#shared/forms/values.ts";
import { editPanel } from "#templates/admin/admin-page.tsx";
import { renderedFieldsSaveForm } from "#templates/components/admin-save-forms.tsx";

/** The Edit-tab panel for one Site content entity (Pages, News). The form
 * posts to the update route of the entity under the list path of the section.
 * It shows the stored value of each box, or the submitted values of a
 * rejected edit under the message. */
export const contentEntityEditPanel =
  <E extends { id: number; name: string }>(
    listPath: string,
    getEditForm: () => {
      fields: readonly Field[];
      render: (values: FieldValues) => string;
    },
  ) =>
  (entity: E, submitted: SubmittedValueProps = {}): JSX.Element => {
    const editForm = getEditForm();
    return editPanel(submitted.error)(
      renderedFieldsSaveForm(t("common.save_changes"), entity.name)(
        `${listPath}/${entity.id}/edit`,
        editForm.render(
          submitted.values ?? entityToFieldValues(entity, editForm.fields, {}),
        ),
      ),
    );
  };
