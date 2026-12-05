// effects: pure
/**
 * The shared frame for pages that edit one entry belonging to a parent record
 * (a question's answer, an attribute's option). It holds the admin page
 * shell, a back link to the parent, and the heading with a small line naming
 * the parent. Below sit the entry's edit form and the page's own sections
 * (stats, related records, the delete link).
 */

import type { Child } from "#jsx/jsx-runtime.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { BackButton } from "#templates/components/actions.tsx";
import type { AdminSession } from "#types";

export type ChildEditFrame = {
  /** The route that the nav marks, for example the question list. */
  route: AdminDestinationId;
  /** Link back to the parent record's page. */
  backHref: string;
  backLabel: string;
  /** Small line under the heading naming the parent record. */
  context: string;
  /** POST target of the entry's edit form. */
  formAction: string;
  heading: string;
  title: string;
};

export const childEditPage =
  (frame: ChildEditFrame) =>
  (
    session: AdminSession,
    error: string | undefined,
    formContent: Child,
    after: Child,
  ): string =>
    renderAdminPageSpec({
      body: (
        <>
          <p>
            <BackButton href={frame.backHref}>{frame.backLabel}</BackButton>
          </p>

          <div class="prose">
            <h1>{frame.heading}</h1>
            <p>
              <small>{frame.context}</small>
            </p>
          </div>

          <CsrfForm action={frame.formAction}>{formContent}</CsrfForm>

          {after}
        </>
      ),
      flash: { error },
      route: frame.route,
      session,
      title: frame.title,
    });
