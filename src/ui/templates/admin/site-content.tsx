/**
 * Shared template blocks for the Site tab's content editors (Pages, News):
 * the pre-filled edit form and the guide footer.
 */

import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import type { Field } from "#shared/forms/field.ts";
import { entityToFieldValues, type FieldValues } from "#shared/forms/values.ts";
import { editPanel } from "#templates/admin/admin-page.tsx";
import { GuideFooter } from "#templates/components/actions.tsx";
import {
  type RenderedFieldsSaveForm,
  renderedFieldsSaveForm,
} from "#templates/components/save-form.tsx";
import type { AdminLevel } from "#types";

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

/** The "Guide: …" help link for a Site content page, rendered as a
 * `GuideFooter` at the bottom of the body (matching every other admin page)
 * and jumping to the given guide section anchor. The site editors are
 * owner+editor but `/admin/guide` is staff-only, so it's role-gated — editors
 * see no footer rather than a link that 403s. */
export const contentGuideFooter = (
  anchor: string,
  adminLevel: AdminLevel,
): JSX.Element => (
  <GuideFooter adminLevel={adminLevel} href={`/admin/guide#${anchor}`}>
    <Raw html={t("common.guide_website_content")} />
  </GuideFooter>
);
