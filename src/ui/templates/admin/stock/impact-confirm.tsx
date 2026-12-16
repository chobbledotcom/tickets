// effects: pure
/** Shared HTML confirmation page when a pool, kit, or listing-link edit
 *  changes requirements or credits on active customer orders. */

import { t } from "#i18n";
import type { AdminDestinationId } from "#shared/admin-surface.ts";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import type {
  CatalogEditImpact,
  CatalogImpactEntry,
} from "#shared/stock/forecast/catalog-impact.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { attendeeStockHref } from "#templates/admin/stock/shared.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import type { AdminSession } from "#types";

const impactTable = defineTable<CatalogImpactEntry>([
  translatedTableColumn("stock.impact.col_order", (row) => (
    <a href={attendeeStockHref(row.attendeeId)}>
      {row.attendeeName} — {row.listingName}
    </a>
  )),
  translatedTableColumn("stock.impact.col_dates", (row) =>
    row.window === null
      ? t("stock.allocation.undated")
      : formatDateRangeLabel(row.window.startDay, row.window.endDay),
  ),
  translatedTableColumn("stock.impact.col_changes", (row) => (
    <ul>
      {row.changes.map((c) => (
        <li>
          {t("stock.impact.change_line", {
            afterAllocated: c.afterAllocated,
            afterRequired: c.afterRequired,
            beforeAllocated: c.beforeAllocated,
            beforeRequired: c.beforeRequired,
            resource: c.resourceName,
          })}
        </li>
      ))}
    </ul>
  )),
]);

export type CatalogImpactConfirmView = {
  readonly action: string;
  readonly cancelHref: string;
  readonly fields: readonly (readonly [string, string])[];
  readonly impact: CatalogEditImpact;
  readonly route: AdminDestinationId;
  readonly stale: boolean;
};

/** Render the before/after impact confirmation page, re-posting the original
 *  form fields plus the reviewed `confirmImpact` token on confirmation. */
export const stockImpactConfirmPage = (
  view: CatalogImpactConfirmView,
  session: AdminSession,
): string =>
  renderAdminPageSpec({
    body: (
      <>
        {view.stale ? (
          <ErrorAlert>{t("stock.impact.error.changed")}</ErrorAlert>
        ) : null}
        <Panel title={t("stock.impact.heading")}>
          <p>{t("stock.impact.intro")}</p>
          {renderTable(impactTable, view.impact.affected)}
          <div class="actions">
            <AdminPostForm action={view.action} layout="inline">
              {hiddenInputs([
                ...view.fields,
                ["confirmImpact", view.impact.fingerprint],
              ])}
              <SubmitButton icon="check">
                {t("stock.impact.apply_action")}
              </SubmitButton>
            </AdminPostForm>
            <a class="btn outline" href={view.cancelHref}>
              {t("stock.impact.cancel_action")}
            </a>
          </div>
        </Panel>
      </>
    ),
    guide: true,
    route: view.route,
    session,
    title: t("stock.impact.title"),
  });
