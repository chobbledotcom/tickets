// effects: pure
import type { LossOrderView, LossPagePreview } from "#db/stock/loss.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { calendarDaysLabel } from "#shared/booking-date-labels.ts";
import { utcDay } from "#shared/booking-days.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import type { LossAffectedRange } from "#shared/stock/loss-impact.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { bookingDateLabelOrNull } from "#templates/admin/attendee-detail.tsx";
import { stockViewField } from "#templates/admin/attendee-transfer.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";

const rangeLabel = (range: LossAffectedRange): string => {
  if (range.firstDay === null) return t("stock.booking.no_date");
  if (range.lastDay === null) {
    return t("stock.loss.from_day", { day: formatDateLabel(range.firstDay) });
  }
  return calendarDaysLabel(utcDay(range.firstDay), utcDay(range.lastDay));
};

const orderDetails = (order: LossOrderView): string => {
  const dates = bookingDateLabelOrNull(order) ?? t("stock.booking.no_date");
  const suffix =
    order.status === "checked_out"
      ? ` — ${t("stock.item_status.checked_out")}`
      : "";
  return ` — ${order.listingName} ×${order.quantity} (${dates})${suffix}`;
};

const OrderRow = ({ order }: { readonly order: LossOrderView }) => (
  <li>
    <a href={adminPath("attendeeStock", { attendeeId: order.attendeeId })}>
      {order.attendeeName}
    </a>
    {orderDetails(order)}
  </li>
);

const OrderSection = ({
  heading,
  note,
  orders,
}: {
  readonly heading: string;
  readonly note?: string;
  readonly orders: readonly LossOrderView[];
}) =>
  orders.length === 0 ? null : (
    <>
      <h4>{heading}</h4>
      {note && <p class="small">{note}</p>}
      <ul>
        {orders.map((order) => (
          <OrderRow order={order} />
        ))}
      </ul>
    </>
  );

/** Confirmation panel shown before permanently marking checked-out stock lost. */
export const lossReview = (
  { back, path, view }: { back: string; path: string; view: string },
  preview: LossPagePreview,
  error?: string,
) => (
  <Panel title={t("stock.loss.heading")}>
    {error && <ErrorAlert>{error}</ErrorAlert>}
    <p>
      {t("stock.loss.summary", {
        count: preview.lostQuantity,
        name: preview.itemName,
        sku: preview.sku,
      })}
    </p>
    <p>
      {preview.trackingMode === UNIT_TRACKING_MODE
        ? t("stock.loss.unit_impact")
        : t("stock.loss.bulk_impact", {
            current: preview.beforeSupply,
            quantity: preview.lostQuantity,
            remaining: preview.afterSupply,
            sku: preview.sku,
          })}
    </p>
    <h3>{t("stock.loss.upcoming_heading")}</h3>
    {preview.affectedRanges.length === 0 ? (
      <p>{t("stock.loss.no_upcoming")}</p>
    ) : (
      <ul>
        {preview.affectedRanges.map((r) => (
          <li>
            {t("stock.loss.shortage_change", {
              after: r.afterShortage,
              before: r.beforeShortage,
              dates: rangeLabel(r),
              demand: r.demand,
            })}
          </li>
        ))}
      </ul>
    )}
    {preview.affectedHolds.length > 0 && (
      <>
        <h4>{t("stock.loss.affected_holds")}</h4>
        <ul>
          {preview.affectedHolds.map((h) => (
            <li>
              {t("stock.loss.hold_row", {
                first: formatDateLabel(h.firstDay),
                id: h.id,
                last: formatDateLabel(h.lastDay),
                quantity: h.quantity,
              })}
            </li>
          ))}
        </ul>
      </>
    )}
    <OrderSection
      heading={t("stock.loss.affected_orders")}
      orders={preview.affectedOrders}
    />
    <OrderSection
      heading={t("stock.loss.undated_orders")}
      orders={preview.undatedOrders}
    />
    <OrderSection
      heading={t("stock.loss.past_heading")}
      note={t("stock.loss.past_note")}
      orders={preview.pastOrders}
    />
    <AdminPostForm action={path} layout="inline">
      {stockViewField(view)}
      {hiddenInputs([
        ["action", "mark_lost"],
        ["bookingId", String(preview.bookingId)],
        ["reservationId", String(preview.reservationId)],
        ["revision", String(preview.revision)],
        ["previewToken", preview.previewToken],
      ])}
      <SubmitButton class="danger" icon="trash-2">
        {t("stock.loss.confirm")}
      </SubmitButton>
      <a href={back}>{t("common.cancel")}</a>
    </AdminPostForm>
  </Panel>
);
