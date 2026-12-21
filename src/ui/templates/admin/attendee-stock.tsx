// effects: pure
import type { BookingStock } from "#db/stock/booking-stock.ts";
import { t } from "#i18n";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { itemAt } from "#shared/required-value.ts";
import type {
  BookingAvailability,
  ReservationCommand,
} from "#shared/stock/booking-availability.ts";
import type {
  BookingNeeds,
  NeededItem,
  NeededPool,
} from "#shared/stock/kit-counts.ts";
import { MAX_STOCK_SKU_LENGTH } from "#shared/stock/primitives.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { StockBookingSection } from "#templates/admin/attendee-detail.tsx";
import {
  holdSummary,
  transferInputs,
} from "#templates/admin/attendee-transfer.tsx";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import type { StockItemChoice } from "#templates/admin/stock/link-section.tsx";
import {
  StockQuantity,
  stockCountColumn,
  wordColumn,
} from "#templates/admin/stock/shared.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import {
  AdminGetForm,
  AdminPostForm,
} from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { ErrorAlert, ErrorNote } from "#templates/components/error.tsx";
import { renderStackedTable } from "#templates/components/table.tsx";
import {
  quantityColumn,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";

type AvailabilityResults = Extract<BookingAvailability, { kind: "results" }>;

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

const itemColumns: readonly TableColumn<StockItemChoice | Reservation>[] = [
  recordLinkColumn(
    "stock.listing_stock.item",
    "stockItem",
    (item) => ("stockItemId" in item ? item.stockItemId : item.id),
    (item) => item.name,
  ),
  translatedTableColumn("stock.item.sku", (item) => item.sku),
];

const stockTable = defineTable<NeededItem>([...itemColumns, ...needColumns]);

const reservationColumns: readonly TableColumn<Reservation>[] = [
  ...itemColumns,
  quantityColumn("stock.item.quantity", (row) => row.quantity),
  stockCountColumn("stock.booking.extra", "extra"),
];

const availabilityColumns: readonly TableColumn<Choice>[] = [
  ...itemColumns,
  translatedTableColumn("stock.item.location", (item) => item.locationPath),
  wordColumn("stock.item.status", "stock.item_status", "status"),
  stockCountColumn("stock.item.quantity", "quantity"),
  stockCountColumn("stock.hold.held", "held"),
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

type FixedFields =
  | Extract<ReservationCommand, { action: "cancel" }>
  | Omit<
      Extract<ReservationCommand, { action: "reserve" }>,
      "quantity" | "includeKit"
    >;

const reservationForm = (
  path: string,
  command: FixedFields,
  choice?: Choice,
) => (
  <AdminPostForm action={path} layout="inline">
    {hiddenInputs(
      Object.entries(command).map(([key, value]) => [key, String(value)]),
    )}
    {choice ? (
      <>
        <StockQuantity
          label={t("stock.booking.batch", { count: String(choice.limit) })}
          limit={choice.limit}
          trackingMode={choice.trackingMode}
        />
        {kitOption(choice)}
        <SubmitButton icon="plus">{t("stock.booking.reserve")}</SubmitButton>
      </>
    ) : (
      <SubmitButton class="secondary" icon="x">
        {t("stock.booking.cancel")}
      </SubmitButton>
    )}
  </AdminPostForm>
);

const reservationRows = <Row extends Reservation | Choice>(
  columns: readonly TableColumn<Row>[],
  rows: readonly Row[],
  stockPath: string,
  bookingId: number,
) => {
  const action = (row: Row) => {
    if ("stockItemId" in row) {
      return reservationForm(stockPath, {
        action: "cancel",
        bookingId,
        reservationId: row.id,
        revision: row.revision,
      });
    }
    return row.reserveKey === null
      ? null
      : reservationForm(
          stockPath,
          {
            action: "reserve",
            bookingId,
            reserveKey: row.reserveKey,
            stockItemId: row.id,
          },
          row,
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
  { bookingId, reservations }: BookingStock,
) =>
  reservations.length > 0 && (
    <>
      <h5>{t("stock.booking.assignments")}</h5>
      {reservations.some((row) => row.extra > 0) && (
        <p class="small">{t("stock.booking.extra_hint")}</p>
      )}
      {reservationRows(reservationColumns, reservations, stockPath, bookingId)}
    </>
  );

const stockTableOrNote = (needs?: BookingNeeds): JSX.Element => {
  if (needs?.kind === "broken") {
    return <ErrorNote>{t("stock.booking.broken")}</ErrorNote>;
  }
  if (needs && (needs.items.length > 0 || needs.pools.length > 0)) {
    return (
      <>
        {needs.items.length > 0 && renderStackedTable(stockTable, needs.items)}
        {needs.pools.length > 0 && renderStackedTable(poolTable, needs.pools)}
      </>
    );
  }
  return <p>{t("stock.booking.none")}</p>;
};

/* jscpd:ignore-start -- static data, not code */
const viewKeys = {
  all: {
    emptyKey: "stock.booking.empty_all",
    scopeKey: "stock.filter.showing_all",
  },
  needed: {
    emptyKey: "stock.booking.empty_needed",
    scopeKey: "stock.booking.needed_items",
  },
  sku: {
    emptyKey: "stock.booking.empty_sku",
    scopeKey: "stock.filter.search_for",
  },
} satisfies Record<
  AvailabilityResults["mode"],
  { emptyKey: string; scopeKey: string }
>;
/* jscpd:ignore-end */

const availabilityResults = (
  stockPath: string,
  neededPath: string,
  booking: BookingStock,
  results: AvailabilityResults,
): JSX.Element => {
  const { after, bookingId, items, mode, next, sku } = results;
  const allPath = `${neededPath}&all=1`;
  const firstPage = mode === "all" ? allPath : neededPath;
  const { emptyKey, scopeKey } = viewKeys[mode];
  const heading =
    booking.startAt || booking.date
      ? "stock.booking.available_for_booking"
      : "stock.booking.available_today";
  return (
    <section data-stock-availability={bookingId}>
      <div class="stock-booking-heading">
        <h5 autofocus tabindex="-1">
          {t(heading)}
        </h5>
        <a href={stockPath}>{t("stock.booking.hide")}</a>
      </div>
      <p class="small">
        {t("stock.booking.counts", { id: String(bookingId) })}
      </p>
      {heading === "stock.booking.available_today" && (
        <p class="small">{t("stock.booking.all_dates")}</p>
      )}
      <AdminGetForm action={stockPath} layout="inline">
        <input name="booking" type="hidden" value={bookingId} />
        <label>
          {t("stock.booking.full_sku")}
          <input
            maxlength={MAX_STOCK_SKU_LENGTH}
            name="sku"
            type="search"
            value={sku}
          />
        </label>
        <SubmitButton icon="search">{t("stock.filter.search")}</SubmitButton>
      </AdminGetForm>
      <div class="table-action-btns">
        <span>
          {t("stock.filter.showing")}: {t(scopeKey, { q: sku })}
        </span>
        {mode !== "needed" && (
          <a href={neededPath}>{t("stock.booking.show_needed")}</a>
        )}
        {mode === "needed" && <a href={allPath}>{t("stock.booking.browse")}</a>}
        {mode === "sku" && (
          <a href={allPath}>{t("stock.booking.clear_search")}</a>
        )}
        {after > 0 && <a href={firstPage}>{t("stock.booking.first")}</a>}
      </div>
      {items.length === 0 ? (
        <p>{t(emptyKey)}</p>
      ) : (
        reservationRows(availabilityColumns, items, stockPath, bookingId)
      )}
      {liveHolds(stockPath, results)}
      {next !== undefined && (
        <a href={`${firstPage}&after=${next}`}>{t("stock.labels.next")}</a>
      )}
    </section>
  );
};

const bookingAvailability = (
  stockPath: string,
  booking: BookingStock,
  availability: BookingAvailability,
): JSX.Element | null => {
  if (booking.checkDay === null) return null;
  const neededPath = `${stockPath}?booking=${booking.bookingId}`;
  if (
    availability.kind === "results" &&
    availability.bookingId === booking.bookingId
  ) {
    return availabilityResults(stockPath, neededPath, booking, availability);
  }
  return <a href={neededPath}>{t("stock.booking.check")}</a>;
};

export const AttendeeStockPanel = ({
  availability,
  bookings,
  error,
  stockPath,
}: {
  availability: BookingAvailability;
  bookings: readonly BookingStock[];
  error: string | undefined;
  stockPath: string;
}): JSX.Element => (
  <div class="record-sheet-document stock-work">
    <Panel title={t("stock.booking.heading")}>
      {error && <ErrorAlert>{error}</ErrorAlert>}
      {availability.kind === "invalid" && (
        <ErrorAlert>{t("stock.booking.invalid")}</ErrorAlert>
      )}
      {bookings.length === 0
        ? stockTableOrNote()
        : bookings.map((booking) => (
            <StockBookingSection
              booking={booking}
              bookingId={booking.bookingId}
            >
              {stockTableOrNote(booking.needs)}
              {reservations(stockPath, booking)}
              {bookingAvailability(stockPath, booking, availability)}
            </StockBookingSection>
          ))}
    </Panel>
  </div>
);
