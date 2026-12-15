// effects: pure

import type { StockAllocationConfirmView } from "#db/stock/allocation-reads.ts";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { type Child, Fragment } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { withReturnUrl } from "#shared/return-url-field.tsx";
import {
  type AllocationTransitionTarget,
  MAX_TRANSITION_TARGETS,
} from "#shared/stock/allocation-wire.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  type DeliveryAllocationEvent,
  STOCK_ALLOCATION_MACHINE,
  type StockAllocationEvent,
  type StockAllocationStatus,
} from "#shared/stock/machines.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { REVISION_FIELD } from "#shared/stock/revision.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { ConfirmPage } from "#templates/admin/confirm-page.tsx";
import { RevisionInput } from "#templates/admin/stock/shared.tsx";
import {
  Icon,
  type IconName,
  SubmitButton,
} from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import { catalogLabel } from "#templates/fields/picklist-options.ts";
import type { AdminSession } from "#types";

type AllocationActionRow = AllocationTransitionTarget & {
  readonly status: StockAllocationStatus;
};

export type DeliveryActionRow = AllocationActionRow & {
  readonly allowedEvents: readonly DeliveryAllocationEvent[];
};

type DeliveryContext = {
  readonly date: string;
  readonly selectedDate?: string | null | undefined;
};

export type AllocationActionsInput =
  | (DeliveryContext & {
      readonly rows: DeliveryActionRow | readonly DeliveryActionRow[];
    })
  | {
      readonly returnTo: string;
      readonly rows: AllocationActionRow | readonly AllocationActionRow[];
    };

type SingleActionInput =
  | (DeliveryContext & { readonly row: DeliveryActionRow })
  | { readonly returnTo: string; readonly row: AllocationActionRow };

type BulkActionInput =
  | (DeliveryContext & { readonly rows: readonly DeliveryActionRow[] })
  | {
      readonly returnTo: string;
      readonly rows: readonly AllocationActionRow[];
    };

export const allocationStatusWord = catalogLabel("stock.allocation_status");

type BulkKeys = { readonly allKey: string; readonly batchKey: string };
type EventControl = { bulk: BulkKeys | null; icon: IconName };

const CONTROLS: Readonly<Record<StockAllocationEvent, EventControl>> = {
  cancel: { bulk: null, icon: "x" },
  check_out: {
    bulk: {
      allKey: "stock.allocation.checkout_all",
      batchKey: "stock.allocation.checkout_batch",
    },
    icon: "arrow-right",
  },
  mark_lost: { bulk: null, icon: "trash-2" },
  return: {
    bulk: {
      allKey: "stock.allocation.return_all",
      batchKey: "stock.allocation.return_batch",
    },
    icon: "rotate-ccw",
  },
};

const rowAllowsDeliveryEvent = (
  row: DeliveryActionRow,
  event: StockAllocationEvent,
): boolean => row.allowedEvents.some((allowed) => allowed === event);

const bulkLabel = (
  event: StockAllocationEvent,
  total: number,
): string | null => {
  const { bulk } = CONTROLS[event];
  if (bulk === null) return null;
  return total > MAX_TRANSITION_TARGETS
    ? t(bulk.batchKey, { limit: MAX_TRANSITION_TARGETS, total })
    : t(bulk.allKey, { count: total });
};

export const SelectedDateInput = ({
  selectedDate,
}: {
  readonly selectedDate?: string | null | undefined;
}): JSX.Element | null =>
  selectedDate ? (
    <input name="selectedDate" type="hidden" value={selectedDate} />
  ) : null;

const AllocationTransitionForm = ({
  children,
  className,
  origin,
}: {
  readonly children: Child;
  readonly className?: string | undefined;
  readonly origin: DeliveryContext | { readonly returnTo: string };
}) => {
  const delivery = "date" in origin;
  return (
    <AdminPostForm
      action={adminPath(
        delivery ? "deliveriesStock" : "stockAllocationTransition",
        {},
      )}
      class={className}
      layout="inline"
    >
      {delivery ? (
        <>
          <input name="date" type="hidden" value={origin.date} />
          <SelectedDateInput selectedDate={origin.selectedDate} />
        </>
      ) : (
        <input name="returnTo" type="hidden" value={origin.returnTo} />
      )}
      {children}
    </AdminPostForm>
  );
};

const singlePostForm = (
  origin: DeliveryContext | { readonly returnTo: string },
  row: AllocationActionRow,
  event: StockAllocationEvent,
  label: string,
) => {
  const delivery = "date" in origin;
  return (
    <AllocationTransitionForm
      className={delivery ? "delivery-stock-action" : undefined}
      origin={origin}
    >
      <input name="allocationId" type="hidden" value={row.id} />
      <RevisionInput revision={row.revision} />
      <input name="event" type="hidden" value={event} />
      {delivery ? (
        <button type="submit">{label}</button>
      ) : (
        <SubmitButton icon={CONTROLS[event].icon}>{label}</SubmitButton>
      )}
    </AllocationTransitionForm>
  );
};

const singleFormFor = (
  input: SingleActionInput,
  event: StockAllocationEvent,
): JSX.Element | null => {
  const label = t(`stock.allocation.event.${event}`);
  if ("date" in input) {
    return rowAllowsDeliveryEvent(input.row, event)
      ? singlePostForm(input, input.row, event, label)
      : null;
  }
  if (event === "mark_lost") {
    const href = withReturnUrl(
      adminPath("stockAllocationMarkLost", { id: input.row.id }),
      input.returnTo,
    );
    return (
      <span class="danger-action">
        <a class="btn danger" href={href}>
          <Icon name={CONTROLS[event].icon} />
          <span>{label}</span>
        </a>
      </span>
    );
  }
  return singlePostForm(input, input.row, event, label);
};

const bulkFormFor = (
  input: BulkActionInput,
  event: StockAllocationEvent,
): JSX.Element | null => {
  const delivery = "date" in input;
  const eligible = delivery
    ? input.rows.filter((row) => rowAllowsDeliveryEvent(row, event))
    : input.rows;
  if (eligible.length < 2) return null;
  const label = bulkLabel(event, eligible.length);
  if (label === null) return null;
  const batch = eligible.slice(0, MAX_TRANSITION_TARGETS);
  return (
    <AllocationTransitionForm origin={input}>
      {batch.map(({ id, revision }) => (
        <input name="target" type="hidden" value={`${id}:${revision}`} />
      ))}
      <input name="event" type="hidden" value={event} />
      <SubmitButton icon={CONTROLS[event].icon}>{label}</SubmitButton>
    </AllocationTransitionForm>
  );
};

const singleForms = (input: SingleActionInput) =>
  STOCK_ALLOCATION_MACHINE.eventsFrom(input.row.status).flatMap((event) => {
    const form = singleFormFor(input, event);
    return form === null ? [] : [form];
  });

const bulkForms = (input: BulkActionInput) =>
  ACTIVE_ALLOCATION_STATUSES.flatMap((status) => {
    const matching = <Row extends AllocationActionRow>(rows: readonly Row[]) =>
      rows.filter((row) => row.status === status);
    const grouped: BulkActionInput =
      "date" in input
        ? {
            date: input.date,
            rows: matching(input.rows),
            selectedDate: input.selectedDate,
          }
        : { returnTo: input.returnTo, rows: matching(input.rows) };
    if (grouped.rows.length < 2) return [];
    return STOCK_ALLOCATION_MACHINE.eventsFrom(status).flatMap((event) => {
      const form = bulkFormFor(grouped, event);
      return form === null ? [] : [form];
    });
  });

export const allocationActions = (
  input: AllocationActionsInput,
): JSX.Element => {
  if (isReadOnly()) return Fragment({});
  const forms =
    "date" in input
      ? "status" in input.rows
        ? singleForms({
            date: input.date,
            row: input.rows,
            selectedDate: input.selectedDate,
          })
        : bulkForms({
            date: input.date,
            rows: input.rows,
            selectedDate: input.selectedDate,
          })
      : "status" in input.rows
        ? singleForms({ returnTo: input.returnTo, row: input.rows })
        : bulkForms({ returnTo: input.returnTo, rows: input.rows });
  return "date" in input || forms.length === 0 ? (
    Fragment({ children: forms })
  ) : (
    <div class="actions">{forms}</div>
  );
};

export const allocationActionsColumn = <Row extends AllocationActionRow>(
  returnTo: string,
): TableColumn<Row> =>
  translatedTableColumn("stock.allocation.actions", (row) =>
    allocationActions({ returnTo, rows: row }),
  );

/** Server-rendered confirmation page before permanently marking stock lost. */
export const stockAllocationMarkLostPage = (
  row: StockAllocationConfirmView,
  session: AdminSession,
  returnTo: string,
): string => {
  const remaining = Math.max(0, row.itemQuantity - row.quantity);
  return ConfirmPage({
    action: adminPath("stockAllocationMarkLost", { id: row.id }),
    buttonText: t("stock.allocation.mark_lost_button"),
    children: (
      <p>
        <a href={returnTo}>{t("common.cancel")}</a>
      </p>
    ),
    confirm: {
      args: { name: escapeHtml(row.itemName), sku: escapeHtml(row.sku) },
      key: "stock.allocation.mark_lost_confirm",
    },
    confirmName: false,
    danger: true,
    heading: t("stock.allocation.mark_lost_heading"),
    hiddenFields: { [REVISION_FIELD]: String(row.revision) },
    label: "",
    name: "",
    note:
      row.trackingMode === UNIT_TRACKING_MODE
        ? { key: "stock.allocation.mark_lost_unit_impact" }
        : {
            args: {
              current: row.itemQuantity,
              quantity: row.quantity,
              remaining,
              sku: row.sku,
            },
            key: "stock.allocation.mark_lost_bulk_impact",
          },
    returnUrl: returnTo,
    route: "stockAllocationMarkLost",
    session,
    title: t("stock.allocation.mark_lost_title"),
  });
};
