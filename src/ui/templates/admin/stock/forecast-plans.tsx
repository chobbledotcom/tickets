// effects: pure
/** Connected cross-order plan groups, constraint notes, and atomic approval
 *  forms displayed on the warehouse Forecast page. */

import type { ForecastPlanMeta } from "#db/stock/forecast/reads.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { formatDateLabel } from "#shared/date-labels.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { requireValue } from "#shared/required-value.ts";
import { reviewedDatesLabel } from "#shared/stock/allocations/date-label.ts";
import { stockItemLabel } from "#shared/stock/format.ts";
import {
  type ForecastPlanGroup,
  PLAN_DIFF_KEYS,
  PLAN_NOTE_KEYS,
  PLAN_STATUS_KEYS,
  type PlanChangeDiff,
  type PlanConstraintNote,
  type ProposedPick,
  wireApproveStockPlanBody,
} from "#shared/stock/plan/result.ts";
import { indexByBookingId } from "#shared/stock/plan/verify.ts";
import { attendeeStockHref } from "#templates/admin/stock/shared.tsx";
import { WritableOnly } from "#templates/admin/writable-only.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";

type PlanGroupBaseProps = {
  readonly from: string;
  readonly meta: ForecastPlanMeta;
  readonly returnTo: string;
  readonly to: string;
};

const formatNoteText = (
  note: PlanConstraintNote,
  meta: ForecastPlanMeta,
): string => {
  if (note.reason === "claimed_by_order") {
    const blockerId = requireValue(
      note.blockingListingAttendeeId,
      "Claimed-by-order note missing blocking booking",
    );
    const blocker = requiredMapValue(meta.bookingsById, blockerId);
    return t(PLAN_NOTE_KEYS[note.reason], {
      customer: blocker.attendeeName,
      listing: blocker.listingName,
      sku: note.sku,
    });
  }
  if (note.reason === "accessory_shortage") {
    return t(PLAN_NOTE_KEYS[note.reason], {
      accessory: requireValue(
        note.blockingSku,
        "Accessory shortage note missing blocking SKU",
      ),
      sku: note.sku,
    });
  }
  return t(PLAN_NOTE_KEYS[note.reason], { sku: note.sku });
};

const shortResourceName = (
  kind: "item" | "pool",
  id: number,
  meta: ForecastPlanMeta,
): string =>
  kind === "pool"
    ? requiredMapValue(meta.poolsById, id)
    : stockItemLabel(requiredMapValue(meta.itemsById, id));

const SuggestedOrderRow = ({
  bookingId,
  meta,
  picks,
  quantity,
}: {
  readonly bookingId: number;
  readonly meta: ForecastPlanMeta;
  readonly picks: readonly ProposedPick[];
  readonly quantity: number | undefined;
}): JSX.Element => {
  const booking = requiredMapValue(meta.bookingsById, bookingId);
  const window = requireValue(booking.window, "Plan booking missing dates");
  return (
    <li id={`plan-booking-${bookingId}`}>
      <a href={attendeeStockHref(booking.attendeeId)}>
        {booking.attendeeName} — {booking.listingName}
        {quantity === undefined ? null : ` ×${quantity}`}
      </a>{" "}
      ({reviewedDatesLabel(window)})
      {picks.length > 0 ? (
        <ul>
          {picks.map((pick) => {
            const item = requiredMapValue(meta.itemsById, pick.stockItemId);
            return (
              <li>
                <a href={adminPath("stockItem", { id: pick.stockItemId })}>
                  {t("stock.plan.pick_line", {
                    name: item.name,
                    quantity: pick.quantity,
                    sku: item.sku,
                  })}
                </a>
              </li>
            );
          })}
        </ul>
      ) : null}
    </li>
  );
};

const PlanGroupBody = ({
  approveKey,
  from,
  group,
  meta,
  returnTo,
  to,
}: PlanGroupBaseProps & {
  readonly approveKey: string | undefined;
  readonly group: ForecastPlanGroup;
}): JSX.Element => {
  const { result } = group;
  const reviewed = indexByBookingId(group.review?.bookings ?? []);
  const picksByBooking =
    result.kind === "suggested"
      ? Map.groupBy(result.picks, (pick) => pick.listingAttendeeId)
      : new Map<number, readonly ProposedPick[]>();
  const datesText = group.dates.map(formatDateLabel).join(", ");
  const approvePayload =
    result.kind === "suggested" && group.review !== null && approveKey
      ? JSON.stringify(
          wireApproveStockPlanBody({
            bookingIds: group.bookingIds,
            idempotencyKey: approveKey,
            picks: result.picks,
            review: group.review,
          }),
        )
      : null;

  return (
    <div class="plan-group" id={group.groupId}>
      <p>
        <strong>{t(PLAN_STATUS_KEYS[result.kind])}</strong> ·{" "}
        {t("stock.plan.dates_label", { dates: datesText })}
      </p>
      {result.kind === "short" ? (
        <p class="danger-text">
          {t("stock.plan.short_summary", {
            day: formatDateLabel(result.day),
            missing: result.missing,
            resource: shortResourceName(
              result.resourceKind,
              result.resourceId,
              meta,
            ),
          })}
        </p>
      ) : null}
      {result.kind === "incompatible" ? (
        <p class="danger-text">{t("stock.plan.incompatible_summary")}</p>
      ) : null}
      {result.kind === "not_verified" ? (
        <p>{t("stock.plan.not_verified_summary")}</p>
      ) : null}
      <ul>
        {group.bookingIds.map((bookingId) => (
          <SuggestedOrderRow
            bookingId={bookingId}
            meta={meta}
            picks={picksByBooking.get(bookingId) ?? []}
            quantity={reviewed.get(bookingId)?.quantity}
          />
        ))}
      </ul>
      {group.notes.length > 0 ? (
        <>
          <h4>{t("stock.plan.why_heading")}</h4>
          <ul>
            {group.notes.map((note) => (
              <li>{formatNoteText(note, meta)}</li>
            ))}
          </ul>
        </>
      ) : null}
      {approvePayload !== null ? (
        <WritableOnly>
          <AdminPostForm
            action={adminPath("stockForecastApprove", {})}
            layout="inline"
          >
            {hiddenInputs([
              ["from", from],
              ["planPayload", approvePayload],
              ["returnTo", returnTo],
              ["to", to],
            ])}
            <SubmitButton icon="check">
              {t("stock.plan.approve_action")}
            </SubmitButton>
          </AdminPostForm>
        </WritableOnly>
      ) : null}
    </div>
  );
};

/** Render drift differences returned when an approval raced another edit. */
export const PlanDriftAlert = ({
  diffs,
}: {
  readonly diffs: readonly PlanChangeDiff[];
}): JSX.Element => (
  <ErrorAlert>
    <p>{t("stock.plan.error.changed")}</p>
    <ul>
      {diffs.map((diff) => (
        <li>{t(PLAN_DIFF_KEYS[diff.kind], { detail: diff.detail })}</li>
      ))}
    </ul>
  </ErrorAlert>
);

/** Render each connected planning group once at the top of Forecast. */
export const ForecastPlanGroupsSection = ({
  approveKeys,
  from,
  groups,
  meta,
  returnTo,
  to,
}: PlanGroupBaseProps & {
  readonly approveKeys: ReadonlyMap<string, string>;
  readonly groups: readonly ForecastPlanGroup[];
}): JSX.Element | null =>
  groups.length === 0 ? null : (
    <Panel title={t("stock.plan.heading")}>
      {groups.map((group) => (
        <PlanGroupBody
          approveKey={approveKeys.get(group.groupId)}
          from={from}
          group={group}
          meta={meta}
          returnTo={returnTo}
          to={to}
        />
      ))}
    </Panel>
  );
