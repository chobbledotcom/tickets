// effects: pure
import type * as v from "valibot";
import type { ReservationReview } from "#db/stock/reservation-command.ts";
import { t } from "#i18n";
import { formatDateLabel } from "#shared/date-labels.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { requireValue } from "#shared/required-value.ts";
import type { ReservationForm } from "#shared/stock/booking-availability.ts";
import type { StockHold } from "#shared/stock/holds.ts";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";

type Review = Extract<
  v.InferOutput<typeof ReservationForm>,
  { action: "reviewHold" }
>;

export const holdSummary = (
  id: number,
  quantity: number,
  { heldFor, lastDay }: Pick<StockHold, "heldFor" | "lastDay">,
) => (
  <p>
    {t("stock.transfer.source", {
      count: quantity,
      day: formatDateLabel(lastDay),
      heldFor,
      id: String(id),
    })}
  </p>
);

export const transferInputs = ({
  bookingId,
  holdId,
  holdRevision,
  quantity,
  stockItemId,
}: Omit<Review, "action" | "includeKit">) =>
  hiddenInputs([
    ["bookingId", String(bookingId)],
    ["holdId", String(holdId)],
    ["holdRevision", String(holdRevision)],
    ["quantity", String(quantity)],
    ["stockItemId", String(stockItemId)],
  ]);

export const stockViewField = (view: string) =>
  view ? <input name="view" type="hidden" value={view} /> : null;

export const transferReview = (
  { path, back, view }: { path: string; back: string; view: string },
  customer: string,
  listing: string,
  command: Review,
  review: ReservationReview,
) => {
  const { firstDay, lastDay, bookingQuantity, items, reviewKey } = review;
  const hold = requireValue(review.hold, "Missing hold for transfer");
  const date = firstDay
    ? t("stock.transfer.days", {
        first: formatDateLabel(firstDay),
        last: formatDateLabel(requireValue(lastDay, "Missing last day")),
      })
    : t("stock.booking.no_date");
  return (
    <Panel title={t("stock.transfer.review")}>
      {holdSummary(command.holdId, command.quantity, hold)}
      <h4>
        {t("stock.transfer.target", {
          booking: String(command.bookingId),
          customer,
          listing,
        })}
      </h4>
      <p>{t("stock.booking.details", { count: bookingQuantity, date })}</p>
      {!firstDay && <p>{t("stock.booking.all_dates")}</p>}
      <ul>
        {items.map(({ stockItemId, quantity, sku }) => {
          const label =
            stockItemId === command.stockItemId
              ? "stock.transfer.item"
              : "stock.transfer.part";
          return <li>{t(label, { count: quantity, sku })}</li>;
        })}
      </ul>
      <p>
        <strong>{t("stock.transfer.warning")}</strong>
      </p>
      <AdminPostForm action={path} layout="inline">
        {transferInputs(command)}
        {stockViewField(view)}
        <input name="action" type="hidden" value="transfer" />
        <input name="reviewKey" type="hidden" value={reviewKey} />
        {command.includeKit && (
          <input name="includeKit" type="hidden" value="1" />
        )}
        <SubmitButton icon="arrow-right">
          {t("stock.transfer.confirm")}
        </SubmitButton>
        <a href={back}>{t("common.cancel")}</a>
      </AdminPostForm>
    </Panel>
  );
};
