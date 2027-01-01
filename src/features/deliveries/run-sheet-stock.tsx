// effects: pure
/**
 * Stock handover section rendering for the delivery run sheet.
 *
 * External customer names and admin links never appear here.
 */

import type {
  EvaluatedStockLine,
  StockReservationView,
} from "#db/stock/booking-stock.ts";
import {
  BulkHandoverButtons,
  checkOutButton,
  returnControls,
} from "#features/stock/booking-actions.tsx";
import { HandoverSummary } from "#features/stock/handover.tsx";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import type { HandoverCommand } from "#shared/stock/booking-availability.ts";
import { checkoutBlockers, handoverFor } from "#shared/stock/handover.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { catalogLabel } from "#templates/fields/picklist-options.ts";

/** Stock state for one booking line on the run sheet, scoped to its legs. */
export type DeliveryStockLine = EvaluatedStockLine & {
  readonly allowedEvents: readonly HandoverCommand["action"][];
};

type ScopedAllocation = StockReservationView & {
  readonly allowedEvents: readonly HandoverCommand["action"][];
  readonly returnBins: EvaluatedStockLine["returnBins"];
};

type RunSheetStockData = {
  action_form: string;
  location: string;
  name: string;
  quantity: number;
  sku: string;
  status: string;
  status_label: string;
};

const itemStatusWord = catalogLabel("stock.item_status");

export const selectedDateInput = (selectedDate: DateString | null) =>
  selectedDate
    ? hiddenInputs([["selectedDate", selectedDate]])
    : hiddenInputs([]);

const deliveryStockForm = (
  date: DateString,
  selectedDate: DateString | null,
  action: string,
  fields: readonly (readonly [string, string])[],
  controls: JSX.Element,
  className = "delivery-stock-action",
): JSX.Element => (
  <AdminPostForm
    action="/admin/deliveries/stock"
    class={className}
    layout="inline"
  >
    {hiddenInputs([["date", date], ["action", action], ...fields])}
    {selectedDateInput(selectedDate)}
    {controls}
  </AdminPostForm>
);

type StockContext = {
  readonly date: DateString;
  readonly selectedDate: DateString | null;
  readonly today: DateString;
};

const checkoutHtml = (
  row: ScopedAllocation,
  ctx: StockContext,
  baseFields: readonly (readonly [string, string])[],
): string => {
  if (!row.canCheckOut) {
    const ended = row.lastDay !== null && row.lastDay < ctx.today;
    return String(
      <small class="delivery-stock-action">
        {t(ended ? "stock.booking.ended" : "stock.booking.blocked")}
      </small>,
    );
  }
  return String(
    deliveryStockForm(
      ctx.date,
      ctx.selectedDate,
      "check_out",
      baseFields,
      checkOutButton(),
    ),
  );
};

const singleStockAction = (
  row: ScopedAllocation,
  ctx: StockContext,
): string => {
  if (isReadOnly()) return "";
  const baseFields = [
    ["reservationId", String(row.id)],
    ["revision", String(row.revision)],
    ["itemRevision", String(row.itemRevision)],
  ] as const;
  if (row.status === "reserved" && row.allowedEvents.includes("check_out")) {
    return checkoutHtml(row, ctx, baseFields);
  }
  if (row.status === "checked_out" && row.allowedEvents.includes("return")) {
    const controls = returnControls(row.returnBins, row);
    return controls
      ? String(
          deliveryStockForm(
            ctx.date,
            ctx.selectedDate,
            "return",
            baseFields,
            controls,
          ),
        )
      : escapeHtml(t("stock.booking.no_bins"));
  }
  return "";
};

const statusLabelFor = (row: ScopedAllocation): string => {
  const base = itemStatusWord(row.status);
  const usable =
    row.rawItemStatus === "available" ||
    (row.trackingMode === "unit" && row.rawItemStatus === "checked_out");
  return usable ? base : `${base} (${itemStatusWord(row.rawItemStatus)})`;
};

const unassignedRequirements = (lines: readonly DeliveryStockLine[]) =>
  lines.flatMap(({ needs }) => {
    if (needs.kind !== "items") return [];
    const entries = [
      ...needs.items.map((item) => ({ ...item, label: item.sku })),
      ...needs.pools.map((pool) => ({ ...pool, label: pool.name })),
    ];
    return entries
      .filter((entry) => entry.quantity > entry.assigned)
      .map((entry) => `${entry.label}: ${entry.assigned}/${entry.quantity}`);
  });

const stockSummaryHtml = (
  attendeeId: number,
  lines: readonly DeliveryStockLine[],
): string => {
  if (!lines.length) return "";
  const handover = handoverFor(lines.map((line) => line.handover));
  const overdue = lines.some((line) => line.overdue);
  const broken = lines.some((line) => line.needs.kind === "broken");
  const missing = unassignedRequirements(lines);
  if (handover.status === null && !overdue && !broken && !missing.length) {
    return "";
  }
  return String(
    <>
      <HandoverSummary
        blockerNames={new Map()}
        currentAttendeeId={attendeeId}
        handover={handover}
        showOrders={false}
      />
      {overdue && <p class="danger-text">{t("stock.handover.overdue")}</p>}
      {broken && <p class="danger-text">{t("stock.booking.broken")}</p>}
      {missing.length > 0 && <p class="small">{missing.join(" · ")}</p>}
    </>,
  );
};

export const bookingStockData = (
  attendeeId: number,
  lines: readonly DeliveryStockLine[],
  date: DateString,
  today: DateString,
  selectedDate: DateString | null,
) => {
  const allocations: ScopedAllocation[] = lines.flatMap((line) =>
    line.reservations.map((row) => ({
      ...row,
      allowedEvents: line.allowedEvents,
      returnBins: line.returnBins,
    })),
  );
  const dropOffCandidates = lines
    .filter((line) => line.allowedEvents.includes("check_out"))
    .flatMap((line) => line.handover.reservations);
  const checkOutRows = allocations.filter(
    (row) =>
      row.status === "reserved" && row.allowedEvents.includes("check_out"),
  );
  const returnRows = allocations.filter(
    (row) =>
      row.status === "checked_out" && row.allowedEvents.includes("return"),
  );
  const bulkForm = BulkHandoverButtons({
    canCheckOutAll:
      checkOutRows.every((row) => row.canCheckOut) &&
      checkoutBlockers(dropOffCandidates).length === 0,
    checkOutRows,
    className: "delivery-stock-bulk",
    renderForm: (event, targets, button) =>
      deliveryStockForm(
        date,
        selectedDate,
        "bulk_handover",
        [
          ["event", event],
          ["targets", JSON.stringify(targets)],
        ],
        button,
        "inline",
      ),
    returnRows,
  });
  return {
    stock: allocations.map(
      (item): RunSheetStockData => ({
        action_form: singleStockAction(item, { date, selectedDate, today }),
        location: escapeHtml(item.locationPath),
        name: escapeHtml(item.name),
        quantity: item.quantity,
        sku: escapeHtml(item.sku),
        status: escapeHtml(item.status),
        status_label: escapeHtml(statusLabelFor(item)),
      }),
    ),
    stock_bulk_form: bulkForm === null ? "" : String(bulkForm),
    stock_skus: escapeHtml(
      allocations
        .map((item) =>
          item.quantity > 1 ? `${item.sku} ×${item.quantity}` : item.sku,
        )
        .join(", "),
    ),
    stock_summary: stockSummaryHtml(attendeeId, lines),
  };
};
