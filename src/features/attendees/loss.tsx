// effects: pure
import type { LossOrderView, LossPagePreview } from "#db/stock/loss.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface/index.ts";
import { flashMessage } from "#shared/flash/fields.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import type { LossAffectedRange } from "#shared/stock/loss-impact.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { Panel } from "#templates/components/dashboard.tsx";
import {
  BookingDateRange,
  DateRange,
  ShortDate,
} from "#templates/components/dates.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import { ReviewConfirmForm } from "./transfer.tsx";

const RangeLabel = ({ range }: { readonly range: LossAffectedRange }) => {
  if (range.firstDay === null) return <>{t("stock.booking.no_date")}</>;
  if (range.lastDay === null) {
    return (
      <>
        {t("stock.loss.from_day_start")} <ShortDate date={range.firstDay} />{" "}
        {t("stock.loss.from_day_end")}
      </>
    );
  }
  return <DateRange firstDay={range.firstDay} lastDay={range.lastDay} />;
};

const shortageText = (range: LossAffectedRange, supply: number): string =>
  range.beforeShortage > 0
    ? t("stock.loss.shortage_increased", {
        after: range.afterShortage,
        before: range.beforeShortage,
        demand: range.demand,
        supply,
      })
    : t("stock.loss.shortage_new", {
        after: range.afterShortage,
        demand: range.demand,
        supply,
      });

const OrderRow = ({ order }: { readonly order: LossOrderView }) => (
  <li>
    <a href={adminPath("attendeeStock", { attendeeId: order.attendeeId })}>
      {order.attendeeName}
    </a>
    {`: ${order.listingName} ×${order.quantity} (`}
    <BookingDateRange fallback={t("stock.booking.no_date")} period={order} />
    {")"}
    {order.status === "checked_out"
      ? ` · ${t("stock.item_status.checked_out")}`
      : ""}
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
) => {
  const isUnit = preview.trackingMode === UNIT_TRACKING_MODE;
  const holdsHref = `${adminPath("stockItem", { id: preview.stockItemId })}#holds`;
  return (
    <Panel title={t("stock.loss.heading")}>
      {error && <ErrorAlert>{flashMessage(error)}</ErrorAlert>}
      <p class="small">
        <strong>{t("stock.booking.column")}:</strong>{" "}
        {preview.booking.listingName} (
        <BookingDateRange
          fallback={t("stock.booking.no_date")}
          period={preview.booking}
        />
        )
      </p>
      <p>
        <strong>
          {isUnit
            ? t("stock.loss.unit_summary", {
                name: preview.itemName,
                sku: preview.sku,
              })
            : t("stock.loss.bulk_summary", {
                count: preview.lostQuantity,
                name: preview.itemName,
                sku: preview.sku,
              })}
        </strong>
      </p>
      <div class="warning">
        {isUnit
          ? t("stock.loss.unit_impact")
          : t("stock.loss.bulk_impact", {
              current: preview.beforeSupply,
              remaining: preview.afterSupply,
              sku: preview.sku,
            })}
      </div>
      <h3>{t("stock.loss.upcoming_heading")}</h3>
      {preview.affectedRanges.length === 0 ? (
        <p>{t("stock.loss.no_upcoming")}</p>
      ) : (
        <ul>
          {preview.affectedRanges.map((r) => (
            <li>
              <RangeLabel range={r} />
              {`: ${shortageText(r, preview.afterSupply)}`}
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
                <a href={holdsHref}>{h.heldFor}</a>
                {`: ×${h.quantity} (`}
                <DateRange firstDay={h.firstDay} lastDay={h.lastDay} />
                {")"}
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
      <ReviewConfirmForm
        back={back}
        buttonClass="danger"
        icon="alert-triangle"
        label={t("stock.loss.confirm")}
        path={path}
        view={view}
      >
        {hiddenInputs([
          ["action", "mark_lost"],
          ["bookingId", String(preview.bookingId)],
          ["reservationId", String(preview.reservationId)],
          ["revision", String(preview.revision)],
          ["previewToken", preview.previewToken],
        ])}
      </ReviewConfirmForm>
    </Panel>
  );
};
