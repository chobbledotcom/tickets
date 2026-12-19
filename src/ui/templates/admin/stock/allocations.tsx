// effects: pure
/** Booking stock allocation panels: Attendee Stock tab and compact active
 *  stock summary shared by Attendee Overview and Attendee Logistics tabs. */

import type {
  AttendeeStockLineView,
  ManualHoldCandidate,
} from "#db/stock/allocations/attendee-reads.ts";
import type { StockPicker } from "#db/stock/allocations/picker.ts";
import type { ActiveBookingAllocation } from "#db/stock/allocations/reads.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import {
  isAllocationActive,
  isStockItemUsable,
} from "#shared/stock/machines.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import {
  AllocateForm,
  type AllocateFormRetry,
} from "#templates/admin/stock/allocate-form.tsx";
import {
  allocationActions,
  allocationActionsColumn,
  allocationStatusWord,
} from "#templates/admin/stock/allocation-actions.tsx";
import { Handover, OrderCoverage } from "#templates/admin/stock/handover.tsx";
import { ReleaseHoldForm } from "#templates/admin/stock/holds.tsx";
import {
  defineWritableActionTable,
  TableOrEmpty,
} from "#templates/admin/stock/link-section.tsx";
import {
  allocationDateText,
  itemStatusWord,
  ReturnLocations,
} from "#templates/admin/stock/shared.tsx";
import { transferHoldReviewHref } from "#templates/admin/stock/transfer-hold.tsx";
import {
  WritableOnly,
  WritableParagraphLink,
} from "#templates/admin/writable-only.tsx";
import { ActionButton } from "#templates/components/actions.tsx";
import { AdminGetForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { ErrorAlert } from "#templates/components/error.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";

const stockItemIdentityColumns = <
  Row extends {
    readonly locationPath: string;
    readonly locationId: number;
    readonly quantity: number;
    readonly sku: string;
  },
>(
  getId: (row: Row) => number,
  getName: (row: Row) => string,
) => [
  recordLinkColumn("stock.item.sku", "stockItem", getId, (row: Row) => row.sku),
  translatedTableColumn("common.name", getName),
  recordLinkColumn(
    "stock.item.location",
    "stockLocation",
    (row: Row) => row.locationId,
    (row) => row.locationPath,
  ),
  translatedTableColumn("stock.item.quantity", (row: Row) =>
    String(row.quantity),
  ),
];

const activeSummaryTable = defineTable<ActiveBookingAllocation>([
  ...stockItemIdentityColumns<ActiveBookingAllocation>(
    (row) => row.stockItemId,
    (row) => row.itemName,
  ),
  translatedTableColumn("stock.item.status", (row) => (
    <>
      {allocationStatusWord(row.status)}
      {isAllocationActive(row) &&
      !isStockItemUsable({
        status: row.itemStatus,
        trackingMode: row.trackingMode,
      }) ? (
        <span class="danger-text"> ({itemStatusWord(row.itemStatus)})</span>
      ) : null}
    </>
  )),
]);

/** Compact active stock summary shared by Attendee Overview and Logistics tabs. */
export const AttendeeStockSummaryPanel = ({
  allocations,
  attendeeId,
}: {
  allocations: readonly ActiveBookingAllocation[];
  attendeeId: number;
}): JSX.Element | null => {
  if (allocations.length === 0) return null;
  return (
    <Panel title={t("stock.allocation.assigned_heading")}>
      {renderTable(activeSummaryTable, allocations)}
      <WritableParagraphLink href={adminPath("attendeeStock", { attendeeId })}>
        {t("stock.allocation.manage_link")}
      </WritableParagraphLink>
    </Panel>
  );
};

const LogisticsStrip = ({
  line,
  logisticsHref,
}: {
  line: AttendeeStockLineView;
  logisticsHref: string;
}): JSX.Element | null => {
  if (
    !line.startAgentName &&
    !line.endAgentName &&
    !line.startTime &&
    !line.endTime
  ) {
    return null;
  }
  const formatLeg = (
    agent: string | null,
    time: string,
    done: boolean,
  ): string => {
    const text = [agent ?? "—", time].filter((part) => part !== "").join(" · ");
    return done ? `${text} (${t("stock.allocation.leg_done")})` : text;
  };
  return (
    <p class="small">
      <strong>{t("terms.logistics")}:</strong>{" "}
      {t("stock.allocation.dropoff_leg", {
        value: formatLeg(line.startAgentName, line.startTime, line.startDone),
      })}{" "}
      ·{" "}
      {t("stock.allocation.collection_leg", {
        value: formatLeg(line.endAgentName, line.endTime, line.endDone),
      })}{" "}
      · <a href={logisticsHref}>{t("entity.tab.logistics")}</a>
    </p>
  );
};

const manualHoldTable = (
  attendeeId: number,
  listingAttendeeId: number,
  returnTo: string,
) =>
  defineWritableActionTable<ManualHoldCandidate>(
    [
      ...stockItemIdentityColumns<ManualHoldCandidate>(
        (row) => row.id,
        (row) => row.name,
      ),
      translatedTableColumn("stock.hold.held_for", (row) => row.heldFor),
      translatedTableColumn("stock.hold.last_day", (row) => row.lastDay),
    ],
    translatedTableColumn("stock.allocation.actions", (row) => (
      <div class="actions">
        <ActionButton
          href={transferHoldReviewHref({
            attendeeId,
            holdId: row.holdId,
            itemId: row.id,
            listingAttendeeId,
            returnTo,
          })}
          icon="arrow-right"
        >
          {t("stock.allocation.transfer_hold_action")}
        </ActionButton>
        <ReleaseHoldForm
          holdId={row.holdId}
          itemId={row.id}
          returnTo={returnTo}
          revision={row.revision}
        />
      </div>
    )),
  );

const ManualHoldsSection = ({
  attendeeId,
  line,
  returnTo,
}: {
  attendeeId: number;
  line: AttendeeStockLineView;
  returnTo: string;
}): JSX.Element | null => {
  if (line.manualHolds.length === 0) return null;
  const table = manualHoldTable(attendeeId, line.listingAttendeeId, returnTo);
  return (
    <>
      <h4>{t("stock.allocation.manual_holds_heading")}</h4>
      <p class="small">{t("stock.allocation.manual_holds_note")}</p>
      {renderTable(table, line.manualHolds)}
    </>
  );
};

type BookingLinePanelContext = {
  readonly allocateAction: string;
  readonly attendeeId: number;
  readonly filter: StockPicker;
  readonly idempotencyKeys: ReadonlyMap<number, string>;
  readonly lineAllocationsTable: ReturnType<
    typeof defineWritableActionTable<ActiveBookingAllocation>
  >;
  readonly logisticsHref: string | null;
  readonly retry?: AllocateFormRetry | undefined;
  readonly returnTo: string;
};

const BookingStockLinePanel = ({
  context: {
    allocateAction,
    attendeeId,
    filter,
    idempotencyKeys,
    lineAllocationsTable,
    logisticsHref,
    retry,
    returnTo,
  },
  line,
}: {
  context: BookingLinePanelContext;
  line: AttendeeStockLineView;
}): JSX.Element => {
  const dateText = allocationDateText(line) || t("stock.allocation.undated");
  const lineRetry =
    retry !== undefined && retry.listingAttendeeId === line.listingAttendeeId
      ? retry
      : null;
  return (
    <Panel title={`${line.listingName} ×${line.quantity} — ${dateText}`}>
      {logisticsHref !== null ? (
        <LogisticsStrip line={line} logisticsHref={logisticsHref} />
      ) : null}
      {line.overflowItemId !== null && (
        <p role="alert">
          <a href={adminPath("stockItem", { id: line.overflowItemId })}>
            {t("stock.allocation.error.kit_quantity_overflow", {
              id: line.overflowItemId,
            })}
          </a>
        </p>
      )}
      <OrderCoverage line={line} />
      {line.forecastHref !== null ? (
        <p class="small">
          <a href={line.forecastHref}>{t("stock.plan.open_in_forecast")}</a>
        </p>
      ) : null}
      <WritableOnly>
        {allocationActions({
          returnTo,
          rows: line.bulkBlocked
            ? line.allocations.filter((row) => row.status === "checked_out")
            : line.allocations,
        })}
      </WritableOnly>
      <TableOrEmpty
        emptyKey="stock.allocation.none_for_line"
        rows={line.allocations}
        table={lineAllocationsTable}
      />
      {lineRetry !== null ? <ErrorAlert>{lineRetry.error}</ErrorAlert> : null}
      {line.bookingRefunded ? null : (
        <WritableOnly>
          <AllocateForm
            action={allocateAction}
            attendeeId={attendeeId}
            filter={filter}
            idempotencyKey={requiredMapValue(
              idempotencyKeys,
              line.listingAttendeeId,
            )}
            line={line}
            retry={lineRetry}
          />
        </WritableOnly>
      )}
      <ManualHoldsSection
        attendeeId={attendeeId}
        line={line}
        returnTo={returnTo}
      />
    </Panel>
  );
};

/** Full Attendee Stock tab panel (`/admin/attendees/:attendeeId/stock`). */
export const AttendeeStockPanel = ({
  attendeeId,
  filter,
  found,
  idempotencyKeys,
  next,
  lines,
  logisticsEnabled,
  retry,
}: {
  attendeeId: number;
  filter: StockPicker;
  found: boolean;
  idempotencyKeys: ReadonlyMap<number, string>;
  next: number | undefined;
  lines: readonly AttendeeStockLineView[];
  logisticsEnabled: boolean;
  retry?: AllocateFormRetry | undefined;
}): JSX.Element => {
  const returnTo = adminPath("attendeeStock", { attendeeId });
  const topError =
    retry !== undefined &&
    !lines.some((line) => line.listingAttendeeId === retry.listingAttendeeId)
      ? retry.error
      : null;
  if (lines.length === 0) {
    return (
      <>
        {topError !== null ? <ErrorAlert>{topError}</ErrorAlert> : null}
        <p>{t("stock.allocation.no_bookings")}</p>
      </>
    );
  }
  const allocateAction = adminPath("attendeeStockAllocate", { attendeeId });
  const logisticsHref = logisticsEnabled
    ? adminPath("attendeeLogistics", { attendeeId })
    : null;
  const lineAllocationsTable = defineWritableActionTable(
    activeSummaryTable.columns,
    allocationActionsColumn(returnTo),
  );
  return (
    <>
      {topError !== null ? <ErrorAlert>{topError}</ErrorAlert> : null}
      <ReturnLocations />
      <Handover lines={lines} showOrders />
      <Panel title={t("stock.allocation.find_heading")}>
        <AdminGetForm action={returnTo} layout="inline">
          <label for="stock-sku">{t("stock.allocation.exact_sku")}</label>
          <input id="stock-sku" name="sku" type="search" value={filter.sku} />
          <button type="submit">{t("stock.filter.search")}</button>
          {(filter.sku !== "" || filter.after > 0) && (
            <a href={returnTo}>{t("stock.allocation.reset")}</a>
          )}{" "}
          {next !== undefined && (
            <a href={`${returnTo}?after=${next}`} rel="next">
              {t("stock.allocation.next")}
            </a>
          )}
        </AdminGetForm>
        {filter.sku !== "" && !found && (
          <p role="status">{t("stock.allocation.not_found")}</p>
        )}
        <p class="small">{t("stock.allocation.picker_help")}</p>
      </Panel>
      {lines.map((line) => (
        <BookingStockLinePanel
          context={{
            allocateAction,
            attendeeId,
            filter,
            idempotencyKeys,
            lineAllocationsTable,
            logisticsHref,
            retry,
            returnTo,
          }}
          line={line}
        />
      ))}
    </>
  );
};
