// effects: pure
/**
 * The shared frame for pages that edit one entry belonging to a parent record
 * (a question's answer, an attribute's option). It holds the admin page
 * shell and the heading with a small line naming the parent. Below sit the
 * entry's edit form and the page's own sections (stats, related records, the
 * delete link).
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import type { IdRow } from "#shared/ordered-lists/index.ts";
import type { ReorderColumnOptions } from "#shared/tables/column.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import type { AdminSession } from "#types";

/** Build the edit-page renderer for one ordered text child type. Derives the
 *  edit and delete paths from the ordered-list spec, and reads heading, save
 *  label, and title under `prefix`. */
export const childEditPage =
  <Parent extends IdRow>(spec: {
    context: (parent: Parent) => string;
    deleteLabel: string;
    form: { render: (values: { text: string }) => string };
    list: {
      readonly column: (parent: number) => ReorderColumnOptions<IdRow>;
    };
    /** Shared catalog prefix holding `.heading`, `.save`, and `.title`. */
    prefix: string;
    route: AdminDestinationId;
  }) =>
  (
    parent: Parent,
    row: IdRow & { text: string },
    session: AdminSession,
    error: string | undefined,
    slots: { after?: Child; extraFields?: Child } = {},
  ): string => {
    const base = spec.list.column(parent.id).path(row);
    return renderAdminPageSpec({
      body: (
        <>
          <div class="prose">
            <h1>{t(`${spec.prefix}.heading`)}</h1>
            <p>
              <small>{spec.context(parent)}</small>
            </p>
          </div>

          <AdminSaveForm
            action={`${base}/edit`}
            legend={t(`${spec.prefix}.heading`)}
            submitLabel={t(`${spec.prefix}.save`)}
          >
            <Raw html={spec.form.render({ text: row.text })} />
            {slots.extraFields}
          </AdminSaveForm>

          {slots.after}

          <p>
            <a class="danger" href={`${base}/delete`}>
              {t(spec.deleteLabel)}
            </a>
          </p>
        </>
      ),
      flash: { error },
      route: spec.route,
      session,
      title: t(`${spec.prefix}.title`),
    });
  };
