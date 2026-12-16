// effects: pure
/** Reviewed stock-assignment form rendered inside each booking line on the
 *  Attendee Stock tab. */

import type {
  AttendeeStockLineView,
  BookingPickerCandidate,
} from "#db/stock/allocations/attendee-reads.ts";
import type { StockPicker } from "#db/stock/allocations/picker.ts";
import { compact, partition } from "#fp";
import { t } from "#i18n";
import { stockItemLabel } from "#shared/stock/format.ts";
import { ALLOCATION_CREATE_STATUSES } from "#shared/stock/machines.ts";
import {
  MAX_STOCK_LINK_QUANTITY,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import { reviewedOrderHiddenInputs } from "#templates/admin/stock/shared.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";

/** Submitted assignment values carried back into the Stock tab on refusal. */
export type AllocateFormRetry = {
  readonly error: string;
  readonly includeKit: boolean;
  readonly listingAttendeeId: number | null;
  readonly quantity: string;
  readonly stockItemId: number | null;
};

const formatCandidateLabel = (
  item: BookingPickerCandidate,
  hasKitLabel: string,
): string => {
  const details = compact([
    item.locationPath,
    item.trackingMode === UNIT_TRACKING_MODE
      ? null
      : t("stock.allocation.free_qty", { count: item.freeQuantity }),
    item.hasRequiredKit ? hasKitLabel : null,
    item.onHand >= item.freeQuantity
      ? null
      : t("stock.allocation.on_hand_now", { count: item.onHand }),
  ]).join(" · ");
  return `${stockItemLabel(item)} (${details})`;
};

const candidateOptGroups = (
  groups: readonly (readonly [string, readonly BookingPickerCandidate[]])[],
  selectedId: number | null,
): JSX.Element[] => {
  const hasKitLabel = t("stock.allocation.has_kit");
  return groups
    .filter(([, items]) => items.length > 0)
    .map(([labelKey, items]) => (
      <optgroup label={t(labelKey)}>
        {items.map((item) => (
          <option selected={item.id === selectedId} value={String(item.id)}>
            {formatCandidateLabel(item, hasKitLabel)}
          </option>
        ))}
      </optgroup>
    ));
};

const safeRetryQuantity = (
  raw: string,
  candidate: BookingPickerCandidate | null,
): string => {
  if (candidate?.trackingMode === UNIT_TRACKING_MODE) return "1";
  const parsed = parsePositiveInt(raw);
  return parsed !== null && parsed <= MAX_STOCK_LINK_QUANTITY
    ? String(parsed)
    : "1";
};

const assignmentActions = {
  checked_out: {
    icon: "arrow-right",
    label: "stock.allocation.checkout_now_action",
  },
  reserved: { icon: "check", label: "stock.allocation.reserve_action" },
} as const;

/** Form for reserving or checking out one stock item on a reviewed booking line. */
export const AllocateForm = ({
  action,
  attendeeId,
  filter,
  idempotencyKey,
  line,
  retry,
}: {
  action: string;
  attendeeId: number;
  filter: StockPicker;
  idempotencyKey: string;
  line: AttendeeStockLineView;
  retry: AllocateFormRetry | null;
}): JSX.Element | null => {
  if (line.candidates.length === 0) {
    return <p class="small">{t("stock.allocation.no_candidates")}</p>;
  }
  const [recommended, others] = partition(
    (item: BookingPickerCandidate) => item.recommended,
  )(line.candidates);
  const safeCandidate =
    retry !== null && retry.stockItemId !== null
      ? (line.candidates.find((item) => item.id === retry.stockItemId) ?? null)
      : null;
  const selectId = `alloc-item-${line.listingAttendeeId}`;
  const qtyId = `alloc-qty-${line.listingAttendeeId}`;
  const kitId = `alloc-kit-${line.listingAttendeeId}`;
  const filterHidden: readonly (readonly [string, string])[] = [
    ...(filter.sku !== "" ? ([["filterSku", filter.sku]] as const) : []),
    ...(filter.after > 0
      ? ([["filterAfter", String(filter.after)]] as const)
      : []),
  ];
  return (
    <AdminPostForm action={action} layout="inline">
      {reviewedOrderHiddenInputs(
        "assign",
        idempotencyKey,
        {
          attendeeId,
          listingAttendeeId: line.listingAttendeeId,
          orderQuantity: line.quantity,
          window: line.window,
        },
        filterHidden,
      )}
      <label for={selectId}>
        {t("stock.listing_stock.item")}
        <select id={selectId} name="stockItemId" required>
          <option value="">{t("stock.listing_stock.choose_item")}</option>
          {candidateOptGroups(
            [
              ["stock.allocation.recommended_group", recommended],
              ["stock.allocation.other_group", others],
            ],
            safeCandidate?.id ?? null,
          )}
        </select>
      </label>
      <label for={qtyId}>
        {t("stock.item.quantity")}
        <input
          id={qtyId}
          min="1"
          name="quantity"
          required
          type="number"
          value={
            retry === null
              ? "1"
              : safeRetryQuantity(retry.quantity, safeCandidate)
          }
        />
      </label>
      <label for={kitId}>
        <input
          checked={
            retry !== null
              ? retry.includeKit
              : line.candidates.some((item) => item.hasRequiredKit)
          }
          id={kitId}
          name="includeKit"
          type="checkbox"
          value="1"
        />
        {t("stock.allocation.include_kit")}
      </label>
      <div class="actions">
        {ALLOCATION_CREATE_STATUSES.map((status) => (
          <SubmitButton
            icon={assignmentActions[status].icon}
            name="status"
            value={status}
          >
            {t(assignmentActions[status].label)}
          </SubmitButton>
        ))}
      </div>
    </AdminPostForm>
  );
};
