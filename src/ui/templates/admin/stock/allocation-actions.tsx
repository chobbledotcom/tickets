// effects: pure

import { t } from "#i18n";
import { Fragment } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import type { AllocationTransitionTarget } from "#shared/stock/allocation-wire.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  type DeliveryAllocationEvent,
  STOCK_ALLOCATION_MACHINE,
  type StockAllocationEvent,
  type StockAllocationStatus,
} from "#shared/stock/machines.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { RevisionInput } from "#templates/admin/stock/shared.tsx";
import { type IconName, SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";

type AllocationActionRow = AllocationTransitionTarget & {
  readonly status: StockAllocationStatus;
};

type Origin =
  | {
      readonly allowedEvents: readonly DeliveryAllocationEvent[];
      readonly date: string;
    }
  | { readonly returnTo: string };
type Targets = AllocationActionRow | readonly AllocationActionRow[];

export const allocationStatusWord = catalogLabel("stock.allocation_status");

type EventControl = {
  bulkKey: string | null;
  danger: boolean;
  icon: IconName;
};

const CONTROLS: Readonly<Record<StockAllocationEvent, EventControl>> = {
  cancel: { bulkKey: null, danger: false, icon: "x" },
  check_out: {
    bulkKey: "stock.allocation.checkout_all",
    danger: false,
    icon: "arrow-right",
  },
  mark_lost: { bulkKey: null, danger: true, icon: "trash-2" },
  return: {
    bulkKey: "stock.allocation.return_all",
    danger: false,
    icon: "rotate-ccw",
  },
};

const eventLabel = (
  event: StockAllocationEvent,
  rows: Targets,
  origin: Origin,
) => {
  if (
    "date" in origin &&
    !origin.allowedEvents.some((allowed) => allowed === event)
  ) {
    return null;
  }
  if ("status" in rows) return t(`stock.allocation.event.${event}`);
  const { bulkKey } = CONTROLS[event];
  return bulkKey && t(bulkKey, { count: rows.length });
};

const formsFor = (
  origin: Origin,
  status: StockAllocationStatus,
  rows: Targets,
) => {
  const events = STOCK_ALLOCATION_MACHINE.eventsFrom(status);
  if (!events.length) return [];
  const delivery = "date" in origin;
  const driverButton = delivery && "status" in rows;
  const action = adminPath(
    delivery ? "deliveriesStock" : "stockAllocationTransition",
    {},
  );
  const back = delivery ? (
    <input name="date" type="hidden" value={origin.date} />
  ) : (
    <input name="returnTo" type="hidden" value={origin.returnTo} />
  );
  const targets =
    "status" in rows ? (
      <>
        <input name="allocationId" type="hidden" value={rows.id} />
        <RevisionInput revision={rows.revision} />
      </>
    ) : (
      rows.map(({ id, revision }) => (
        <input name="target" type="hidden" value={`${id}:${revision}`} />
      ))
    );
  return events.flatMap((event) => {
    const { danger, icon } = CONTROLS[event];
    const label = eventLabel(event, rows, origin);
    if (label === null) return [];
    const form = (
      <AdminPostForm
        action={action}
        class={driverButton ? "delivery-stock-action" : undefined}
        layout="inline"
      >
        {back}
        {targets}
        <input name="event" type="hidden" value={event} />
        {driverButton ? (
          <button type="submit">{label}</button>
        ) : (
          <SubmitButton {...(danger ? { class: "danger" } : {})} icon={icon}>
            {label}
          </SubmitButton>
        )}
      </AdminPostForm>
    );
    return danger ? <span class="danger-action">{form}</span> : form;
  });
};

const bulkForms = (origin: Origin, rows: readonly AllocationActionRow[]) => {
  const groups = Object.groupBy(rows, (row) => row.status);
  return ACTIVE_ALLOCATION_STATUSES.flatMap((status) => {
    const group = groups[status];
    return group && group.length >= 2 ? formsFor(origin, status, group) : [];
  });
};

export const allocationActions = (
  origin: Origin,
  rows: Targets,
): JSX.Element => {
  if (isReadOnly()) return Fragment({});
  const forms =
    "status" in rows
      ? formsFor(origin, rows.status, rows)
      : bulkForms(origin, rows);
  return "date" in origin || forms.length === 0 ? (
    Fragment({ children: forms })
  ) : (
    <div class="actions">{forms}</div>
  );
};

export const allocationActionsColumn = <Row extends AllocationActionRow>(
  returnTo: string,
): TableColumn<Row> =>
  translatedTableColumn("stock.allocation.actions", (row) =>
    allocationActions({ returnTo }, row),
  );
