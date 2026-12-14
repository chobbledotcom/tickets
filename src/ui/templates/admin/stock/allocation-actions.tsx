// effects: pure
/** Reusable single-row and bulk allocation transition forms shared by the
 *  stock item Overview, attendee Stock tab, and delivery run sheet. */

import { t } from "#i18n";
import { SafeHtml } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import {
  isAllocationActive,
  type StockAllocationEvent,
  type StockAllocationStatus,
} from "#shared/stock/machines.ts";
import { REVISION_FIELD } from "#shared/stock/revision.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { type IconName, SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";

export type AllocationActionRow = {
  readonly id: number;
  readonly revision: number;
  readonly status: StockAllocationStatus;
};

/** Catalog word for one allocation status. */
export const allocationStatusWord = catalogLabel("stock.allocation_status");

const EVENT_ICON: Readonly<Record<StockAllocationEvent, IconName>> = {
  cancel: "x",
  check_out: "arrow-right",
  mark_lost: "trash-2",
  return: "rotate-ccw",
};

type AllocationActionProps = {
  readonly allocation: AllocationActionRow;
  readonly returnTo: string;
};

/** Single-event button posting to `/admin/stock/allocations/transition`. */
const AllocationEventButton = ({
  allocation,
  danger,
  event,
  returnTo,
}: AllocationActionProps & {
  danger?: boolean | undefined;
  event: StockAllocationEvent;
}): JSX.Element => (
  <AdminPostForm
    action={adminPath("stockAllocationTransition", {})}
    layout="inline"
  >
    <input name="returnTo" type="hidden" value={returnTo} />
    <input name="allocationId" type="hidden" value={String(allocation.id)} />
    <input
      name={REVISION_FIELD}
      type="hidden"
      value={String(allocation.revision)}
    />
    <input name="event" type="hidden" value={event} />
    <SubmitButton
      {...(danger ? { class: "danger" } : {})}
      icon={EVENT_ICON[event]}
    >
      {t(`stock.allocation.event.${event}`)}
    </SubmitButton>
  </AdminPostForm>
);

/** Table column rendering per-row allocation transition buttons. */
export const allocationActionsColumn = <Row extends AllocationActionRow>(
  returnTo: string,
): TableColumn<Row> =>
  translatedTableColumn("stock.allocation.actions", (row) => (
    <AllocationRowActions allocation={row} returnTo={returnTo} />
  ));

/** Deliberate action buttons for one active allocation row (none for terminal
 *  rows or read-only mode). */
export const AllocationRowActions = ({
  allocation,
  returnTo,
}: AllocationActionProps): JSX.Element => {
  if (isReadOnly() || !isAllocationActive(allocation)) return new SafeHtml("");
  if (allocation.status === "reserved") {
    return (
      <div class="actions">
        <AllocationEventButton
          allocation={allocation}
          event="check_out"
          returnTo={returnTo}
        />
        <AllocationEventButton
          allocation={allocation}
          event="cancel"
          returnTo={returnTo}
        />
      </div>
    );
  }
  return (
    <div class="actions">
      <AllocationEventButton
        allocation={allocation}
        event="return"
        returnTo={returnTo}
      />
      <span class="danger-action">
        <AllocationEventButton
          allocation={allocation}
          danger
          event="mark_lost"
          returnTo={returnTo}
        />
      </span>
    </div>
  );
};

/** Bulk transition button for 2 or more eligible allocations. */
export const AllocationBulkButton = ({
  action,
  allocations,
  event,
  extraFields,
  label,
  returnTo,
}: {
  action?: string | undefined;
  allocations: readonly AllocationActionRow[];
  event: StockAllocationEvent;
  extraFields?: JSX.Element | undefined;
  label: string;
  returnTo?: string | undefined;
}): JSX.Element => {
  if (isReadOnly() || allocations.length < 2) return new SafeHtml("");
  return (
    <AdminPostForm
      action={action ?? adminPath("stockAllocationTransition", {})}
      layout="inline"
    >
      {returnTo ? (
        <input name="returnTo" type="hidden" value={returnTo} />
      ) : null}
      {extraFields ?? null}
      <input name="event" type="hidden" value={event} />
      {allocations.map((allocation) => (
        <input
          name="target"
          type="hidden"
          value={`${allocation.id}:${allocation.revision}`}
        />
      ))}
      <SubmitButton icon={EVENT_ICON[event]}>{label}</SubmitButton>
    </AdminPostForm>
  );
};
