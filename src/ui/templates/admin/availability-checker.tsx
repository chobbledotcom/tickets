// effects: pure
/**
 * Calendar availability checker.
 *
 * A closed-by-default disclosure on the admin calendar listing every bookable
 * listing with its remaining capacity and price. Listings use the same
 * hidden-checkbox mechanic as `/order`, where a CSS counter drives the
 * floating button. The form submits via GET to `/admin/attendees/new` so
 * chosen listings and the selected date arrive pre-filled. Selection and live
 * count are pure CSS. A small progressive-enhancement script
 * (`client/admin/availability-checker.ts`) only persists open/closed state
 * across a single navigation.
 */

import { t } from "#i18n";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { adminDestinationAllowed, adminPath } from "#shared/admin-surface.ts";
import { formatCurrency } from "#shared/currency.ts";
import { sortByName } from "#shared/name-order.ts";
import { SELECT_PREFIX, START_DATE_FIELD } from "#shared/order-select.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { adminListingLink } from "#templates/admin/admin-page.tsx";
import { AdminGetForm } from "#templates/components/admin-form.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { OrderCartButtonBody } from "#templates/public/order-gallery.tsx";

/** One row of the availability table: a bookable listing and its remaining
 * capacity for the selected date (or overall when no date is selected). */
export type AvailabilityRow = {
  id: number;
  name: string;
  remaining: number;
  total: number;
  unitPrice: number;
  canPayMore: boolean;
};

/** Mirrors the public order card price label. */
const priceLabel = (row: AvailabilityRow): string =>
  row.unitPrice <= 0
    ? t("availability.free")
    : `${row.canPayMore ? t("availability.from_prefix") : ""}${formatCurrency(row.unitPrice)}`;

const baseAvailabilityColumns: readonly TableColumn<AvailabilityRow>[] = [
  translatedTableColumn("availability.listing", adminListingLink),
  translatedTableColumn(
    "availability.remaining",
    (row) => `${row.remaining}/${row.total}`,
    {
      cellAttrs: (row) => ({
        class: row.remaining <= 0 ? "danger" : undefined,
      }),
      class: "quantity",
    },
  ),
  translatedTableColumn("availability.price", priceLabel, {
    class: "amount",
  }),
];

const availabilityColumns: readonly TableColumn<AvailabilityRow>[] = [
  {
    cell: (row) => {
      const field = `${SELECT_PREFIX}${row.id}`;
      return (
        <label class="row-select">
          <input
            aria-label={t("availability.select_listing", { name: row.name })}
            class="order-select"
            id={field}
            name={field}
            type="checkbox"
            value="1"
          />
          <span aria-hidden="true" class="row-select-tick"></span>
        </label>
      );
    },
    header: () => (
      <span class="visually-hidden">{t("availability.select")}</span>
    ),
  },
  ...baseAvailabilityColumns,
];

const availabilityTable = defineTable(availabilityColumns);
const readOnlyAvailabilityTable = defineTable(baseAvailabilityColumns);

/**
 * The availability checker disclosure. Rendered closed. The create-attendee
 * button is hidden by CSS until at least one listing is selected. `date` (the
 * calendar's selected day) rides along as a hidden field so the create form can
 * pre-fill it and show accurate availability. When creating customers is not
 * allowed (for example in read-only mode), the checker renders as a plain table.
 */
export const AvailabilityChecker = ({
  surface,
  rows,
  date,
}: {
  surface: AdminSurfaceContext;
  rows: AvailabilityRow[];
  date: string | null;
}): JSX.Element => {
  const canCreateAttendee = adminDestinationAllowed("attendeeNew", surface);
  const canCreateServiceEvent = adminDestinationAllowed(
    "servicingNew",
    surface,
  );
  const sortedRows = sortByName(rows);
  return (
    <details class="availability-checker" data-availability-checker>
      <summary>{t("availability.check")}</summary>
      <div class="availability-checker-body">
        {/* jscpd:ignore-start -- empty-state/form branch coincidence */}
        {rows.length === 0 ? (
          <p>
            <em>{t("availability.no_bookable_listings")}</em>
          </p>
        ) : !canCreateAttendee ? (
          renderTable(readOnlyAvailabilityTable, sortedRows, {
            tableClass: "availability-table",
          })
        ) : (
          <AdminGetForm
            action={adminPath("attendeeNew", {})}
            class="selectable-form"
            layout="inline"
          >
            {/* jscpd:ignore-end */}
            {date && (
              <input name={START_DATE_FIELD} type="hidden" value={date} />
            )}
            {renderTable(availabilityTable, sortedRows, {
              tableClass: "availability-table",
            })}
            <div class="order-actions">
              <button class="order-cart" type="submit">
                <OrderCartButtonBody
                  icon="user-plus"
                  label={t("availability.create_attendee")}
                />
              </button>
              {canCreateServiceEvent && (
                <button
                  class="order-cart"
                  formaction={adminPath("servicingNew", {})}
                  type="submit"
                >
                  <OrderCartButtonBody
                    icon="hammer"
                    label={t("availability.create_service_event")}
                  />
                </button>
              )}
            </div>
          </AdminGetForm>
        )}
      </div>
    </details>
  );
};
