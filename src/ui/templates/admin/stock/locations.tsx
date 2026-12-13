/**
 * Admin stock location page templates: the list, the create page, the Edit
 * tab with its status buttons, and the delete page.
 */

import type {
  StockLocation,
  StockLocationWithCapacity,
} from "#db/stock/locations.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import type { SubmittedValueProps } from "#shared/form-data.ts";
import { entityToFieldValues, type FieldValues } from "#shared/forms/values.ts";
import { stockLocationRecord } from "#shared/records/stock-locations.ts";
import type { LocationCapacity } from "#shared/stock/calculators.ts";
import { depthOf } from "#shared/stock/hierarchy.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { recordDeletePage, recordName } from "#templates/admin/delete-page.tsx";
import {
  guidedFormPages,
  writableNameColumn,
} from "#templates/admin/resource-pages.tsx";
import {
  CAPACITY_METERS,
  CapacityMeter,
  LocationCapacityPanel,
  locationStockHref,
} from "#templates/admin/stock/metrics.tsx";
import {
  revisionEditPanel,
  StatusPanel,
  sectionedFields,
  wordColumn,
} from "#templates/admin/stock/shared.tsx";
import { ActionButton } from "#templates/components/actions.tsx";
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

/** The columns of the list. The code sits one step in for each location
 *  that the row sits inside, so the list reads as a tree. */
const locationColumns = (): TableColumn<StockLocationWithCapacity>[] => [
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
  translatedTableColumn("stock.location.stock_count", (location) => (
    <a href={locationStockHref(location.id)}>{location.capacity.itemCount}</a>
  )),
  ...CAPACITY_METERS.map((kind) =>
    translatedTableColumn(
      kind.labelKey,
      (location: StockLocationWithCapacity) => (
        <CapacityMeter
          capacity={location.capacity}
          kind={kind}
          locationId={location.id}
        />
      ),
    ),
  ),
];

/** The form values of a stored location. The Inside box holds the path of
 *  the location above it. */
const locationFieldValues = (location: StockLocation) =>
  entityToFieldValues(location, getStockLocationForm().fields, {
    parentPath: (stored) => stored.parentPath,
  });

/** The Edit tab of the page of a location, with live capacity and status
 *  buttons below the form. */
export const StockLocationEditPanel = ({
  capacity,
  location,
  error,
  values,
}: {
  capacity: LocationCapacity;
  location: StockLocation;
} & SubmittedValueProps): JSX.Element => (
  <>
    {revisionEditPanel("stockLocationEdit")(
      location,
      error,
      values,
      locationSections(values ?? locationFieldValues(location)),
    )}
    <LocationCapacityPanel capacity={capacity} locationId={location.id} />
    <StatusPanel kind="location" row={location} />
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
  () => (
    <>
      <ActionButton href={adminPath("stockScanner", {})}>
        {t("stock.scanner.open_action")}
      </ActionButton>
      <ActionButton href={`${adminPath("stockLabels", {})}?source=locations`}>
        {t("stock.labels.print_action")}
      </ActionButton>
    </>
  ),
);
