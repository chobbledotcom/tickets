/**
 * Admin stock location page templates: the list, the create page, the Edit
 * tab with its status buttons, and the delete page.
 */

import type { StockLocation } from "#db/stock/locations.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { entityToFieldValues } from "#shared/forms/values.ts";
import { stockLocationRecord } from "#shared/records/stock-locations.ts";
import type { StockLocationTransition } from "#shared/stock/commands.ts";
import {
  formatVolumeCm3,
  formatWeightG,
  volumeLimitCm3OrNull,
} from "#shared/stock/format.ts";
import { depthOf } from "#shared/stock/hierarchy.ts";
import {
  stockLocationDeletable,
  stockLocationEventsFrom,
} from "#shared/stock/machines.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  guidedFormPages,
  writableNameColumn,
} from "#templates/admin/resource-pages.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getStockLocationForm = fieldsForm(STOCK_SYSTEM.fields.location);

export const stockLocationDeletePage = recordDeletePage<StockLocation>(
  "stockLocationDelete",
  {
    disabled: (location) => !stockLocationDeletable(location),
    name: recordName,
  },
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

/** The fields that hold a limit. A location can leave each one out. */
const LIMIT_KEYS = [
  "innerHeightMm",
  "innerLengthMm",
  "innerWidthMm",
  "maxVolumeCm3",
  "maxWeightG",
] as const;

/** The form values of a stored location. The Inside box holds the path of
 *  the location above it. A limit that the location leaves out shows a blank
 *  box. */
const locationFieldValues = (location: StockLocation) =>
  entityToFieldValues(
    location,
    getStockLocationForm().fields,
    { parentPath: (stored) => stored.parentPath },
    Object.fromEntries(LIMIT_KEYS.map((key) => [key, location[key] ?? ""])),
  );

/** One button for each status that the location can move to. */
const StatusButtons = ({ location }: { location: StockLocation }) => {
  const { id, revision, status } = location;
  const action = adminPath("stockLocationStatus", { id });
  return (
    <div class="actions">
      {stockLocationEventsFrom(status).map((event) => (
        <SaveForm
          action={action}
          submitIcon="arrow-right"
          submitLabel={t(`stock.location.event.${event}`)}
        >
          {hiddenInputs(
            Object.entries({
              event,
              revision,
            } satisfies StockLocationTransition),
          )}
        </SaveForm>
      ))}
    </div>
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
        <input name="revision" type="hidden" value={location.revision} />
        <Raw
          html={getStockLocationForm().render(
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
  getStockLocationForm,
  locationColumns,
  {
    add: "stock.location.add.heading",
    intro: "stock.location.intro",
    none: "stock.location.none",
  },
);
