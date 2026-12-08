/**
 * Admin stock location page templates: the list, the create page, the Edit
 * tab with its status buttons, and the delete page.
 */

import type { StockLocation } from "#db/stock/locations.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { entityToFieldValues } from "#shared/forms/values.ts";
import { stockLocationRecord } from "#shared/records/stock-locations.ts";
import { REVISION_FIELD } from "#shared/stock/commands.ts";
import {
  formatVolumeCm3,
  formatWeightG,
  volumeLimitCm3OrNull,
} from "#shared/stock/format.ts";
import { depthOf } from "#shared/stock/hierarchy.ts";
import { stockLocationEventsFrom } from "#shared/stock/machines.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  guidedFormPages,
  writableNameColumn,
} from "#templates/admin/resource-pages.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { sectionedForm } from "#templates/components/aggregate-sections.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getStockLocationForm = fieldsForm(STOCK_SYSTEM.fields.location);

/** The form as the pages draw it: one fieldset for each section. */
const getSectionedForm = sectionedForm(getStockLocationForm);

export const stockLocationDeletePage = recordDeletePage<StockLocation>(
  "stockLocationDelete",
  { name: recordName },
);

/** A limit as the list shows it. A location with no limit shows a dash. */
const limitText = (
  limit: number | null,
  format: (limit: number) => string,
): string => (limit === null ? "—" : format(limit));

/** The columns of the list. The code sits one step in for each location
 *  that the row sits inside, so the list reads as a tree. */
const locationColumns = (): TableColumn<StockLocation>[] => [
  translatedTableColumn("stock.location.code", (location) => (
    <span title={location.path}>
      {"— ".repeat(depthOf(location.path))}
      {location.code}
    </span>
  )),
  writableNameColumn(
    (location) => adminPath("stockLocation", { id: location.id }),
    (location) => location.name,
  ),
  translatedTableColumn("stock.location.kind", (location) =>
    t(`stock.location_kind.${location.kind}`),
  ),
  translatedTableColumn("stock.location.status", (location) =>
    t(`stock.location_status.${location.status}`),
  ),
  translatedTableColumn("stock.location.max_weight", (location) =>
    limitText(location.maxWeightG, formatWeightG),
  ),
  translatedTableColumn("stock.location.max_volume", (location) =>
    limitText(volumeLimitCm3OrNull(location), formatVolumeCm3),
  ),
];

/** The form values of a stored location. The Inside box holds the path of
 *  the location above it. */
const locationFieldValues = (location: StockLocation) =>
  entityToFieldValues(location, getStockLocationForm().fields, {
    parentPath: (stored) => stored.parentPath,
  });

/** The revision that the page read, as a form sends it back. */
const RevisionInput = ({ location }: { location: StockLocation }) => (
  <input name={REVISION_FIELD} type="hidden" value={location.revision} />
);

/** One form with a button for each event that the status takes. The form
 *  sends the revision that the page read. A status that takes no event
 *  shows no form. */
const StatusButtons = ({ location }: { location: StockLocation }) => {
  const events = stockLocationEventsFrom(location.status);
  return events.length === 0 ? null : (
    <CsrfForm
      action={adminPath("stockLocationStatus", { id: location.id })}
      class="actions"
    >
      <RevisionInput location={location} />
      {events.map((event) => (
        <SubmitButton icon="arrow-right" name="event" value={event}>
          {t(`stock.location.event.${event}`)}
        </SubmitButton>
      ))}
    </CsrfForm>
  );
};

/** The entity page's Edit tab. The hidden revision names the row that the
 *  page read, so a save from a stale page is refused. */
export const StockLocationEditPanel = ({
  location,
  error,
  values,
}: { location: StockLocation } & SubmittedValueProps): JSX.Element => (
  <>
    {recordEditPanel("stockLocationEdit", t("common.save_changes"))(
      location.id,
      error,
      <>
        <RevisionInput location={location} />
        <Raw
          html={getSectionedForm().render(
            values ?? locationFieldValues(location),
          )}
        />
      </>,
    )}
    <h2>{t("stock.location.status")}</h2>
    <p>{t(`stock.location_status.${location.status}`)}</p>
    <StatusButtons location={location} />
  </>
);

export const getStockLocationPages = guidedFormPages(
  stockLocationRecord,
  getSectionedForm,
  locationColumns,
  {
    add: "stock.location.add.heading",
    intro: "stock.location.intro",
    none: "stock.location.none",
  },
);
