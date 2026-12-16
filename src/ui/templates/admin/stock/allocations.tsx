// effects: pure
/** Booking stock allocation panels: Attendee Stock tab and compact active
 *  stock summary shared by Attendee Overview and Attendee Logistics tabs. */

import type {
  ActiveBookingAllocation,
  AttendeeStockLineView,
  BookingPickerCandidate,
} from "#db/stock/allocation-reads.ts";
import type { StockPicker } from "#db/stock/picker.ts";
import { compact, partition } from "#fp";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { stockItemLabel } from "#shared/stock/format.ts";
import {
  ALLOCATION_CREATE_STATUSES,
  isAllocationActive,
  isStockItemUsable,
} from "#shared/stock/machines.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { recordLinkColumn } from "#templates/admin/resource-pages.tsx";
import {
  allocationActions,
  allocationActionsColumn,
  allocationStatusWord,
} from "#templates/admin/stock/allocation-actions.tsx";
import {
  defineWritableActionTable,
  TableOrEmpty,
} from "#templates/admin/stock/link-section.tsx";
import {
  allocationDateText,
  itemStatusWord,
} from "#templates/admin/stock/shared.tsx";
import { WritableParagraphLink } from "#templates/admin/writable-only.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import {
  AdminGetForm,
  AdminPostForm,
} from "#templates/components/admin-form.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { renderTable } from "#templates/components/table.tsx";
import {
  propertyColumns,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";

const activeSummaryTable = defineTable<ActiveBookingAllocation>([
  recordLinkColumn(
    "stock.item.sku",
    "stockItem",
    (row) => row.stockItemId,
    (row) => row.sku,
  ),
  ...propertyColumns([
    ["common.name", "itemName"],
    ["stock.item.location", "locationPath"],
    ["stock.item.quantity", "quantity"],
  ]),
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

const candidateOptGroups = (
  groups: readonly (readonly [string, readonly BookingPickerCandidate[]])[],
): JSX.Element[] => {
  const hasKitLabel = t("stock.allocation.has_kit");
  return groups
    .filter(([, items]) => items.length > 0)
    .map(([labelKey, items]) => (
      <optgroup label={t(labelKey)}>
        {items.map((item) => (
          <option value={String(item.id)}>
            {formatCandidateLabel(item, hasKitLabel)}
          </option>
        ))}
      </optgroup>
    ));
};

const assignmentActions = {
  checked_out: {
    icon: "arrow-right",
    label: "stock.allocation.checkout_now_action",
  },
  reserved: { icon: "check", label: "stock.allocation.reserve_action" },
} as const;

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
  const [recommended, others] = partition(
    (item: BookingPickerCandidate) => item.recommended,
  )(line.candidates);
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
          {candidateOptGroups([
            ["stock.allocation.recommended_group", recommended],
            ["stock.allocation.other_group", others],
          ])}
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
          checked={line.candidates.some((item) => item.hasRequiredKit)}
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

const BookingStockLinePanel = ({
  allocateAction,
  line,
  lineAllocationsTable,
  logisticsHref,
  returnTo,
}: {
  allocateAction: string;
  line: AttendeeStockLineView;
  lineAllocationsTable: ReturnType<
    typeof defineWritableActionTable<ActiveBookingAllocation>
  >;
  logisticsHref: string | null;
  returnTo: string;
}): JSX.Element => {
  const dateText = allocationDateText(line) || t("stock.allocation.undated");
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
      {allocationActions({ returnTo, rows: line.allocations })}
      <TableOrEmpty
        emptyKey="stock.allocation.none_for_line"
        rows={line.allocations}
        table={lineAllocationsTable}
      />
      <AllocateForm action={allocateAction} line={line} />
    </Panel>
  );
};

/** Full Attendee Stock tab panel (`/admin/attendees/:attendeeId/stock`). */
export const AttendeeStockPanel = ({
  attendeeId,
  filter,
  found,
  next,
  lines,
  logisticsEnabled,
}: {
  attendeeId: number;
  filter: StockPicker;
  found: boolean;
  next: number | undefined;
  lines: readonly AttendeeStockLineView[];
  logisticsEnabled: boolean;
}): JSX.Element => {
  const returnTo = adminPath("attendeeStock", { attendeeId });
  if (lines.length === 0) {
    return <p>{t("stock.allocation.no_bookings")}</p>;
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
          allocateAction={allocateAction}
          line={line}
          lineAllocationsTable={lineAllocationsTable}
          logisticsHref={logisticsHref}
          returnTo={returnTo}
        />
      ))}
    </>
  );
};
