// effects: pure
/** Booking stock allocation panels: Attendee Stock tab and compact active
 *  stock summary shared by Attendee Overview and Attendee Logistics tabs. */

import type {
  ActiveBookingAllocation,
  AttendeeStockLineView,
  BookingPickerCandidate,
} from "#db/stock/allocation-reads.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import {
  isAllocationActive,
  isStockItemUsable,
} from "#shared/stock/machines.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { defineTable } from "#shared/tables/definition.ts";
import {
  AllocationBulkButton,
  allocationActionsColumn,
  allocationStatusWord,
} from "#templates/admin/stock/allocation-actions.tsx";
import { TableOrEmpty } from "#templates/admin/stock/link-section.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  propertyColumns,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";

const itemStatusWord = catalogLabel("stock.item_status");

const allocationBaseColumns = <
  Row extends Pick<
    ActiveBookingAllocation,
    | "itemName"
    | "itemStatus"
    | "locationPath"
    | "quantity"
    | "sku"
    | "status"
    | "stockItemId"
  >,
>() => [
  translatedTableColumn<Row>("stock.item.sku", (row) => (
    <a href={adminPath("stockItem", { id: row.stockItemId })}>{row.sku}</a>
  )),
  ...propertyColumns<Row, "itemName" | "locationPath" | "quantity">([
    ["common.name", "itemName"],
    ["stock.item.location", "locationPath"],
    ["stock.item.quantity", "quantity"],
  ]),
  translatedTableColumn<Row>("stock.item.status", (row) => (
    <>
      {allocationStatusWord(row.status)}
      {isAllocationActive(row) &&
      !isStockItemUsable({ status: row.itemStatus }) ? (
        <span class="danger-text"> ({itemStatusWord(row.itemStatus)})</span>
      ) : null}
    </>
  )),
];

const activeSummaryTable = defineTable<ActiveBookingAllocation>(
  allocationBaseColumns<ActiveBookingAllocation>(),
);

/** Compact active stock summary shared by Attendee Overview and Logistics tabs. */
export const AttendeeStockSummaryPanel = ({
  allocations,
  attendeeId,
}: {
  allocations: readonly ActiveBookingAllocation[] | undefined;
  attendeeId: number;
}): JSX.Element | null => {
  if (!allocations || allocations.length === 0) return null;
  return (
    <Panel title={t("stock.allocation.assigned_heading")}>
      {renderTable(activeSummaryTable, allocations)}
      {!isReadOnly() ? (
        <p>
          <a href={adminPath("attendeeStock", { attendeeId })}>
            {t("stock.allocation.manage_link")}
          </a>
        </p>
      ) : null}
    </Panel>
  );
};

const formatCandidateLabel = (item: BookingPickerCandidate): string => {
  const freePart =
    item.trackingMode === UNIT_TRACKING_MODE
      ? ""
      : ` · ${t("stock.allocation.free_qty", { count: item.freeQuantity })}`;
  const kitPart = item.hasRequiredKit
    ? ` · ${t("stock.allocation.has_kit")}`
    : "";
  return `${item.sku} — ${item.name} (${item.locationPath}${freePart}${kitPart})`;
};

const lineAllocationTable = (returnTo: string) =>
  defineTable<AttendeeStockLineView["allocations"][number]>([
    ...allocationBaseColumns<AttendeeStockLineView["allocations"][number]>(),
    allocationActionsColumn(returnTo),
  ]);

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
    const parts = [agent ?? "—", time].filter((part) => part !== "");
    return done
      ? `${parts.join(" · ")} (${t("stock.allocation.leg_done")})`
      : parts.join(" · ");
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

const CandidateOptGroup = ({
  items,
  labelKey,
}: {
  items: readonly BookingPickerCandidate[];
  labelKey: string;
}): JSX.Element | null =>
  items.length === 0 ? null : (
    <optgroup label={t(labelKey)}>
      {items.map((item) => (
        <option value={String(item.id)}>{formatCandidateLabel(item)}</option>
      ))}
    </optgroup>
  );

const AllocateForm = ({
  action,
  line,
}: {
  action: string;
  line: AttendeeStockLineView;
}): JSX.Element | null => {
  if (line.candidates.length === 0) {
    return <p class="small">{t("stock.allocation.no_candidates")}</p>;
  }
  const recommended = line.candidates.filter((item) => item.recommended);
  const others = line.candidates.filter((item) => !item.recommended);
  const defaultIncludeKit = line.candidates[0]?.hasRequiredKit === true;
  const selectId = `alloc-item-${line.listingAttendeeId}`;
  const qtyId = `alloc-qty-${line.listingAttendeeId}`;
  const kitId = `alloc-kit-${line.listingAttendeeId}`;
  return (
    <AdminPostForm action={action} layout="inline">
      <input
        name="listingAttendeeId"
        type="hidden"
        value={String(line.listingAttendeeId)}
      />
      <label for={selectId}>
        {t("stock.listing_stock.item")}
        <select id={selectId} name="stockItemId" required>
          <option value="">{t("stock.listing_stock.choose_item")}</option>
          <CandidateOptGroup
            items={recommended}
            labelKey="stock.allocation.recommended_group"
          />
          <CandidateOptGroup
            items={others}
            labelKey="stock.allocation.other_group"
          />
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
          value="1"
        />
      </label>
      <label for={kitId}>
        <input
          checked={defaultIncludeKit}
          id={kitId}
          name="includeKit"
          type="checkbox"
          value="1"
        />
        {t("stock.allocation.include_kit")}
      </label>
      <SubmitButton icon="check" name="status" value="reserved">
        {t("stock.allocation.reserve_action")}
      </SubmitButton>
      <SubmitButton icon="arrow-right" name="status" value="checked_out">
        {t("stock.allocation.checkout_now_action")}
      </SubmitButton>
    </AdminPostForm>
  );
};

const BookingStockLinePanel = ({
  attendeeId,
  line,
  logisticsEnabled,
  returnTo,
}: {
  attendeeId: number;
  line: AttendeeStockLineView;
  logisticsEnabled: boolean;
  returnTo: string;
}): JSX.Element => {
  const dateText = line.startAt
    ? formatDateRangeLabel(line.startAt, line.endAt)
    : line.listingDate || t("stock.allocation.undated");
  const reserved = line.allocations.filter(
    (alloc) => alloc.status === "reserved",
  );
  const checkedOut = line.allocations.filter(
    (alloc) => alloc.status === "checked_out",
  );
  return (
    <Panel title={`${line.listingName} ×${line.quantity} — ${dateText}`}>
      {logisticsEnabled ? (
        <LogisticsStrip
          line={line}
          logisticsHref={adminPath("attendeeLogistics", { attendeeId })}
        />
      ) : null}
      {line.requirements.length > 0 ? (
        <ul>
          {line.requirements.map((req) => (
            <li>
              {t("stock.allocation.requirement_progress", {
                allocated: req.allocated,
                name: req.name,
                required: req.required,
              })}
            </li>
          ))}
        </ul>
      ) : null}
      {reserved.length >= 2 || checkedOut.length >= 2 ? (
        <div class="actions">
          <AllocationBulkButton
            allocations={reserved}
            event="check_out"
            label={t("stock.allocation.checkout_all", {
              count: reserved.length,
            })}
            returnTo={returnTo}
          />
          <AllocationBulkButton
            allocations={checkedOut}
            event="return"
            label={t("stock.allocation.return_all", {
              count: checkedOut.length,
            })}
            returnTo={returnTo}
          />
        </div>
      ) : null}
      <TableOrEmpty
        emptyKey="stock.allocation.none_for_line"
        rows={line.allocations}
        table={lineAllocationTable(returnTo)}
      />
      <AllocateForm
        action={adminPath("attendeeStockAllocate", { attendeeId })}
        line={line}
      />
    </Panel>
  );
};

/** Full Attendee Stock tab panel (`/admin/attendees/:attendeeId/stock`). */
export const AttendeeStockPanel = ({
  attendeeId,
  lines,
  logisticsEnabled,
}: {
  attendeeId: number;
  lines: readonly AttendeeStockLineView[];
  logisticsEnabled: boolean;
}): JSX.Element => {
  const returnTo = adminPath("attendeeStock", { attendeeId });
  if (lines.length === 0) {
    return <p>{t("stock.allocation.no_bookings")}</p>;
  }
  return (
    <>
      {lines.map((line) => (
        <BookingStockLinePanel
          attendeeId={attendeeId}
          line={line}
          logisticsEnabled={logisticsEnabled}
          returnTo={returnTo}
        />
      ))}
    </>
  );
};
