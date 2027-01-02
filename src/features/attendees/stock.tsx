// effects: pure
import type { BookingLogisticsLeg } from "#db/stock/booking-logistics.ts";
import type { BookingStock } from "#db/stock/booking-stock.ts";
import { reservationForm } from "#features/stock/booking-actions.tsx";
import {
  type AvailabilityResults,
  bookingChoices,
} from "#features/stock/booking-choices.tsx";
import { itemColumns } from "#features/stock/booking-columns.ts";
import { HandoverSummary } from "#features/stock/handover.tsx";
import { packingList } from "#features/stock/packing-list.tsx";
import {
  StockQuantity,
  stockCountColumn,
  wordColumn,
} from "#features/stock/shared-templates.tsx";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface/index.ts";
import { getFlash, getFlashFormId } from "#shared/flash/context.ts";
import { requestFlash } from "#shared/forms/flash.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { itemAt } from "#shared/required-value.ts";
import {
  type BookingAvailability,
  stockView,
} from "#shared/stock/booking-availability.ts";
import type { HandoverView } from "#shared/stock/handover.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { ActionButton, SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { ShortDate } from "#templates/components/dates.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import { renderStackedTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { StockBookingSection } from "./detail.tsx";
import { holdSummary, stockViewField, transferInputs } from "./transfer.tsx";

type Choice = AvailabilityResults["items"][number];

const catalogueColumns: readonly TableColumn<Choice>[] = [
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
    <details class="stock-kit">
      <summary>{t("stock.booking.parts")}</summary>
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
    </details>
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
          class="btn outline"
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

const noticeFor = (formId: string) => {
  if (getFlashFormId() !== formId) return;
  const flash = getFlash();
  const id = Number(flash.result);
  return {
    content: (
      <div class="packing-notice" id={formId} tabindex="-1">
        {requestFlash()}
        {flash.warning && id > 0 && (
          <p class="small">
            <a href={adminPath("stockItem", { id })}>
              {t("stock.loss.open_item")}
            </a>
          </p>
        )}
      </div>
    ),
    id,
  };
};

const catalogue = (
  results: AvailabilityResults,
  reserve: (choice: Choice) => Child,
  notice: ReturnType<typeof noticeFor>,
) => {
  const { items } = results;
  const target = items.find((item) => item.id === notice?.id);
  const action = (item: Choice) => (
    <>
      {reserve(item)}
      {target === item && notice?.content}
    </>
  );
  const writable =
    !isReadOnly() && items.some((item) => item.reserveKey !== null);
  const columns = writable
    ? [...catalogueColumns, translatedTableColumn("common.actions", action)]
    : catalogueColumns;
  return (
    <>
      {(!writable || !target) && notice?.content}
      {items.length > 0 &&
        renderStackedTable(defineTable<Choice>(columns), items)}
    </>
  );
};

const logisticsLegText = (label: string, leg: BookingLogisticsLeg) => (
  <span>
    <strong>{label}:</strong>{" "}
    {leg.date && (
      <>
        <ShortDate date={leg.date} />{" "}
      </>
    )}
    {leg.time && <>{leg.time} · </>}
    {leg.agentName ?? t("stock.logistics.unassigned")}
    {leg.done && <> ({t("stock.logistics.done")})</>}
  </span>
);

const logisticsStrip = (attendeeId: number, booking: BookingStock) => {
  if (!booking.logistics) return null;
  const { collection, dropOff } = booking.logistics;
  return (
    <p class="stock-logistics small muted">
      {logisticsLegText(t("stock.logistics.dropoff"), dropOff)}
      {" · "}
      {logisticsLegText(t("stock.logistics.collection"), collection)}
      {" · "}
      <a href={adminPath("attendeeLogistics", { attendeeId })}>
        {t("terms.logistics")}
      </a>
    </p>
  );
};

const bookingWork = (
  attendeeId: number,
  path: string,
  booking: BookingStock,
  results: AvailabilityResults | null,
  focus: boolean,
  error: string | undefined,
) => {
  const { bookingId } = booking;
  const view = results ? stockView(results) : "";
  const reserve = (row: Choice) =>
    row.reserveKey === null
      ? null
      : reservationForm(
          path,
          view,
          {
            action: "reserve",
            bookingId,
            reserveKey: row.reserveKey,
            stockItemId: row.id,
          },
          reserveControls(row),
        );
  const notice = noticeFor(
    results ? "stock-result" : `stock-handover-${bookingId}`,
  );
  const needed = results?.mode === "needed";
  const list = packingList(
    booking,
    path,
    view,
    needed ? results.items : [],
    reserve,
    !results || needed ? notice : undefined,
  );
  const availability =
    results &&
    ((heading: Child) => (
      <section data-stock-availability={bookingId}>
        <div
          autofocus={focus && !getFlashFormId()}
          class="stock-context"
          tabindex="-1"
        >
          {heading}
          {error && <ErrorAlert>{error}</ErrorAlert>}
        </div>
        {bookingChoices(
          path,
          booking,
          results,
          needed ? list : catalogue(results, reserve, notice),
        )}
        {liveHolds(path, view, results)}
      </section>
    ));
  return (
    <StockBookingSection
      action={
        <>
          {logisticsStrip(attendeeId, booking)}
          {!results && chooser(path, booking)}
        </>
      }
      availability={availability ?? undefined}
      booking={booking}
      bookingId={bookingId}
    >
      {!needed && list}
    </StockBookingSection>
  );
};

const chooser = (path: string, booking: BookingStock) =>
  booking.checkDay !== null && (
    <ActionButton href={`${path}?booking=${booking.bookingId}`} icon="search">
      {t("stock.booking.check")}
    </ActionButton>
  );

export const AttendeeStockPanel = ({
  attendeeId,
  availability,
  blockerNames,
  bookings,
  error,
  handover,
  stockPath,
  focus,
}: {
  attendeeId: number;
  availability: BookingAvailability;
  blockerNames: ReadonlyMap<number, string>;
  bookings: readonly BookingStock[];
  error: string | undefined;
  focus: boolean;
  handover: HandoverView;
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
        <>
          <HandoverSummary
            blockerNames={blockerNames}
            currentAttendeeId={attendeeId}
            handover={handover}
          />
          {bookings.map((booking) =>
            bookingWork(
              attendeeId,
              stockPath,
              booking,
              availability.kind === "results" &&
                availability.bookingId === booking.bookingId
                ? availability
                : null,
              focus,
              error,
            ),
          )}
        </>
      )}
    </Panel>
  </div>
);
