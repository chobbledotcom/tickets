// effects: pure
import type { BookingStock } from "#db/stock/booking-stock.ts";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { getFlash, getFlashFormId } from "#shared/flash-context.ts";
import { requestFlash } from "#shared/forms/flash.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { itemAt } from "#shared/required-value.ts";
import {
  type BookingAvailability,
  stockView,
} from "#shared/stock/booking-availability.ts";
import type {
  BookingNeeds,
  NeededItem,
  NeededPool,
} from "#shared/stock/kit-counts.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { StockBookingSection } from "#templates/admin/attendee-detail.tsx";
import {
  holdSummary,
  stockViewField,
  transferInputs,
} from "#templates/admin/attendee-transfer.tsx";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import {
  reservationActions,
  reservationForm,
} from "#templates/admin/stock/booking-actions.tsx";
import {
  type AvailabilityResults,
  bookingChoices,
} from "#templates/admin/stock/booking-choices.tsx";
import {
  itemColumns,
  reservedItemColumns,
} from "#templates/admin/stock/booking-columns.ts";
import {
  StockQuantity,
  stockCountColumn,
  wordColumn,
} from "#templates/admin/stock/shared.tsx";
import { ActionButton, SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { ErrorAlert, ErrorNote } from "#templates/components/error.tsx";
import { renderStackedTable } from "#templates/components/table.tsx";
import {
  quantityColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";

const needColumns: readonly TableColumn<NeededItem | NeededPool>[] = [
  stockCountColumn("stock.booking.quantity", "quantity"),
  stockCountColumn("stock.booking.assigned", "assigned"),
  quantityColumn("stock.booking.gap", (row) => row.quantity - row.assigned),
];

const poolTable = defineTable<NeededPool>([
  recordLinkColumn(
    "stock.item.pool",
    "stockPool",
    (pool) => pool.id,
    (pool) => pool.name,
  ),
  ...needColumns,
]);

type Reservation = BookingStock["reservations"][number];
type Choice = AvailabilityResults["items"][number];

const [itemLink, itemSku] = itemColumns;

const stockTable = defineTable<NeededItem>([...itemColumns, ...needColumns]);

const reservationColumns: readonly TableColumn<Reservation>[] = [
  ...reservedItemColumns,
  stockCountColumn("stock.booking.extra", "extra"),
];
const statusColumn = wordColumn(
  "stock.item.status",
  "stock.item_status",
  "status",
);

const availabilityColumns = (
  needed: boolean,
  target: Choice | undefined,
): readonly TableColumn<Choice>[] => [
  {
    ...itemLink,
    cell: (item, ctx, index, rows) => (
      <>
        {itemLink.cell(item, ctx, index, rows)}
        {needed && item.poolName && (
          <small class="stock-pool"> {item.poolName}</small>
        )}
      </>
    ),
    cellAttrs: (item) =>
      item === target ? { id: "stock-result", tabindex: -1 } : {},
  },
  itemSku,
  translatedTableColumn("stock.item.location", (item) => item.locationPath),
  statusColumn,
  ...(needed
    ? [stockCountColumn("stock.booking.gap", "gap")]
    : [
        stockCountColumn("stock.item.quantity", "quantity"),
        stockCountColumn("stock.hold.held", "held"),
      ]),
  stockCountColumn("stock.hold.free", "free"),
];

const kitOption = ({ kit, kitLimit }: Choice, held?: number) => {
  if (!kit.length) return null;
  const enough =
    held === undefined
      ? kitLimit > 0
      : kit.every((part) => part.free >= part.quantity * held);
  return (
    <div>
      {kit.map(({ sku, quantity, free }) => (
        <div class="small">
          {t("stock.booking.part", {
            free: String(free),
            quantity: String(quantity),
            sku,
          })}
        </div>
      ))}
      {enough ? (
        <label>
          <input name="includeKit" type="checkbox" value="1" />
          {held === undefined
            ? t("stock.booking.include_kit", { count: String(kitLimit) })
            : t("stock.transfer.include_kit")}
        </label>
      ) : (
        <p class="small">{t("stock.booking.short")}</p>
      )}
    </div>
  );
};

const liveHolds = (
  path: string,
  view: string,
  { bookingId, holds, items }: AvailabilityResults,
) => {
  if (!holds.length) return null;
  const item = itemAt(items, 0, "Missing item for hold");
  const writable = !isReadOnly();
  return (
    <div class="stock-holds">
      <h5>{t("stock.hold.heading")}</h5>
      {holds.map((hold) => (
        <article data-stock-hold={hold.id}>
          {holdSummary(hold.id, hold.quantity, hold)}
          {writable && (
            <AdminPostForm action={path} layout="inline">
              {stockViewField(view)}
              {transferInputs({
                bookingId,
                holdId: hold.id,
                holdRevision: hold.revision,
                quantity: hold.quantity,
                stockItemId: hold.stockItemId,
              })}
              <input name="action" type="hidden" value="reviewHold" />
              {kitOption(item, hold.quantity)}
              <SubmitButton icon="arrow-right">
                {t("stock.transfer.review")}
              </SubmitButton>
            </AdminPostForm>
          )}
        </article>
      ))}
    </div>
  );
};

const reserveControls = (choice: Choice) => (
  <>
    <StockQuantity
      label={t("stock.booking.batch", { count: String(choice.limit) })}
      limit={choice.limit}
      trackingMode={choice.trackingMode}
      value={choice.gap > 0 ? String(Math.min(choice.gap, choice.limit)) : null}
    />
    {kitOption(choice)}
    <SubmitButton icon="plus">{t("stock.booking.reserve")}</SubmitButton>
    {choice.targets[0].checkoutLimit > 0 && (
      <>
        {" "}
        <SubmitButton
          class="secondary"
          icon="arrow-right"
          name="checkout"
          value="1"
        >
          {t("stock.custody.now")}
        </SubmitButton>
      </>
    )}
  </>
);

const reservationRows = <Row extends Reservation | Choice>(
  columns: readonly TableColumn<Row>[],
  rows: readonly Row[],
  stockPath: string,
  booking: BookingStock,
  view: string,
) => {
  const action = (row: Row) => {
    if ("stockItemId" in row) {
      return reservationActions(stockPath, view, booking, row);
    }
    return row.reserveKey === null
      ? null
      : reservationForm(
          stockPath,
          view,
          {
            action: "reserve",
            bookingId: booking.bookingId,
            reserveKey: row.reserveKey,
            stockItemId: row.id,
          },
          reserveControls(row),
        );
  };
  const writable =
    !isReadOnly() &&
    rows.some((row) => !("reserveKey" in row) || row.reserveKey !== null);
  const table = writable
    ? [...columns, translatedTableColumn("common.actions", action)]
    : columns;
  return renderStackedTable(defineTable<Row>(table), rows);
};

const reservations = (
  stockPath: string,
  view: string,
  booking: BookingStock,
) => {
  const { reservations } = booking;
  if (!reservations.length) return null;
  const out = reservations.some((row) => row.status === "checked_out");
  return (
    <details open={out}>
      <summary>
        {t("stock.booking.assignments")} ({reservations.length})
      </summary>
      {reservations.some((row) => row.extra > 0) && (
        <p class="small">{t("stock.booking.extra_hint")}</p>
      )}
      {reservationRows(
        out ? [...reservationColumns, statusColumn] : reservationColumns,
        reservations,
        stockPath,
        booking,
        view,
      )}
    </details>
  );
};

/** After a row disappears, land on the next item in the same list. */
const nextChoice = ({ items, mode }: AvailabilityResults) => {
  const id = Number(getFlash().result);
  if (!id) return;
  const next = items.find(
    (item) => item.id >= id && (mode !== "needed" || item.reserveKey !== null),
  );
  return next === items[0] ? undefined : next;
};

const picker = (
  path: string,
  booking: BookingStock,
  results: AvailabilityResults,
  focus: boolean,
  error: string | undefined,
) => {
  const { bookingId, items, mode } = results;
  const view = stockView(results);
  const targeted = getFlashFormId() === "stock-result";
  const target = targeted ? nextChoice(results) : undefined;
  const columns = availabilityColumns(mode === "needed", target);
  const rows = items.length
    ? reservationRows(columns, items, path, booking, view)
    : null;
  const availability = (heading: Child) => (
    <section data-stock-availability={bookingId}>
      <div
        autofocus={focus && !getFlashFormId()}
        class="stock-context"
        id={target ? undefined : "stock-result"}
        tabindex="-1"
      >
        {heading}
        {targeted && requestFlash()}
        {error && <ErrorAlert>{error}</ErrorAlert>}
      </div>
      {bookingChoices(path, booking, results, rows)}
      {liveHolds(path, view, results)}
    </section>
  );
  return { availability, view };
};

const chooser = (path: string, booking: BookingStock) =>
  booking.checkDay !== null && (
    <ActionButton href={`${path}?booking=${booking.bookingId}`} icon="search">
      {t("stock.booking.check")}
    </ActionButton>
  );

const breakdown = (needs: BookingNeeds, active: boolean) => {
  if (needs.kind === "broken") {
    return !active && <ErrorNote>{t("stock.booking.broken")}</ErrorNote>;
  }
  if (!needs.items.length && !needs.pools.length) {
    return !active && <p>{t("stock.booking.none")}</p>;
  }
  return (
    <details>
      <summary>{t("stock.booking.breakdown")}</summary>
      {needs.items.length > 0 && renderStackedTable(stockTable, needs.items)}
      {needs.pools.length > 0 && renderStackedTable(poolTable, needs.pools)}
    </details>
  );
};

export const AttendeeStockPanel = ({
  availability,
  bookings,
  error,
  stockPath,
  focus,
}: {
  availability: BookingAvailability;
  bookings: readonly BookingStock[];
  error: string | undefined;
  focus: boolean;
  stockPath: string;
}): JSX.Element => (
  <div class="record-sheet-document stock-work">
    <Panel title={t("stock.booking.heading")}>
      {error && availability.kind !== "results" && (
        <ErrorAlert>{error}</ErrorAlert>
      )}
      {!error && availability.kind === "invalid" && (
        <ErrorAlert>{t("stock.booking.invalid")}</ErrorAlert>
      )}
      {bookings.length === 0 ? (
        <p>{t("stock.booking.none")}</p>
      ) : (
        bookings.map((booking) => {
          const handover = `stock-handover-${booking.bookingId}`;
          const active =
            availability.kind === "results" &&
            availability.bookingId === booking.bookingId
              ? picker(stockPath, booking, availability, focus, error)
              : null;
          return (
            <StockBookingSection
              action={!active && chooser(stockPath, booking)}
              availability={active?.availability}
              booking={booking}
              bookingId={booking.bookingId}
            >
              {breakdown(booking.needs, active !== null)}
              {getFlashFormId() === handover && (
                <div id={handover} tabindex="-1">
                  {requestFlash()}
                </div>
              )}
              {reservations(stockPath, active?.view ?? "", booking)}
            </StockBookingSection>
          );
        })
      )}
    </Panel>
  </div>
);
