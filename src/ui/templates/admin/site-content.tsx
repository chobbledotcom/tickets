// effects: pure
/**
 * Shared template blocks for the Site tab's content editors (Pages, News):
 * the pre-filled edit form.
 */

import { t } from "#i18n";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import { entityToFieldValues, type FieldValues } from "#shared/forms/values.ts";
import { editPanel } from "#templates/admin/admin-page.tsx";
import {
  type RenderedFieldsSaveForm,
  renderedFieldsSaveForm,
} from "#templates/components/save-form.tsx";

/** The Edit-tab panel for a Site content editor (Pages, News): a CsrfForm
 * carrying the pre-filled fields and a save button. It draws no heading of its
 * own — the tabbed entity page puts the page title above the tab strip. */
export const contentEditPanel: RenderedFieldsSaveForm = renderedFieldsSaveForm(
  t("common.save_changes"),
);

/** The Edit-tab panel for one Site content entity (Pages, News). The form
 * posts to the update route of the entity under the list path of the section.
 * It shows the stored value of each box, or the submitted values of a
 * rejected edit under the message. */
export const contentEntityEditPanel =
  <E extends { id: number }>(
    listPath: string,
    editForm: {
      fields: readonly Field[];
      render: (values: FieldValues) => string;
    },
  ) =>
  (entity: E, submitted: SubmittedValueProps = {}): JSX.Element =>
    editPanel(submitted.error)(
      contentEditPanel(
        `${listPath}/${entity.id}/edit`,
        editForm.render(
          submitted.values ?? entityToFieldValues(entity, editForm.fields, {}),
        ),
      ),
    );
