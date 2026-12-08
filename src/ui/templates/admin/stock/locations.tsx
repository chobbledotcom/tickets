/**
 * Admin stock location page templates: the list, the create page, the Edit
 * tab with its status buttons, and the delete page.
 */

import type { StockLocation } from "#db/stock/locations.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import { entityToFieldValues, type FieldValues } from "#shared/forms/values.ts";
import { stockLocationRecord } from "#shared/records/stock-locations.ts";
import {
  formatVolumeCm3,
  formatWeightG,
  volumeLimitCm3OrNull,
} from "#shared/stock/format.ts";
import { depthOf } from "#shared/stock/hierarchy.ts";
import { STOCK_LOCATION_MACHINE } from "#shared/stock/machines.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  guidedFormPages,
  writableNameColumn,
} from "#templates/admin/resource-pages.tsx";
import {
  revisionEditPanel,
  StatusPanel,
  sectionedFields,
  wordColumn,
} from "#templates/admin/stock/shared.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { fieldsForm } from "#templates/fields/record-fields.ts";

export const getStockLocationForm = fieldsForm(STOCK_SYSTEM.fields.location);

/** The fields of the location form, in their fieldsets. */
const locationSections = (values?: FieldValues): JSX.Element =>
  sectionedFields(getStockLocationForm().fields, values);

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
  wordColumn("stock.location.kind", "stock.location_kind", "kind"),
  wordColumn("stock.location.status", "stock.location_status", "status"),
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

/** The Edit tab of the page of a location, with the status and its
 *  buttons below the form. */
export const StockLocationEditPanel = ({
  location,
  error,
  values,
}: { location: StockLocation } & SubmittedValueProps): JSX.Element => (
  <>
    {revisionEditPanel("stockLocationEdit")(
      location,
      error,
      values,
      locationSections(values ?? locationFieldValues(location)),
    )}
    <StatusPanel
      events={STOCK_LOCATION_MACHINE.eventsFrom(location.status)}
      kind="location"
      route="stockLocationStatus"
      row={location}
    />
  </>
);

export const getStockLocationPages = guidedFormPages(
  stockLocationRecord,
  () => ({ render: () => String(locationSections()) }),
  locationColumns,
  {
    add: "stock.location.add.heading",
    intro: "stock.location.intro",
    none: "stock.location.none",
  },
  "sections",
);
