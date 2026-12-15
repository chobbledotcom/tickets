// effects: pure

import type { StockAllocationConfirmView } from "#db/stock/allocation-reads.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { type Child, Fragment, SafeHtml } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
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
import {
  ActionButton,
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

type ActionOrigin =
  | ({ readonly kind: "delivery" } & DeliveryContext)
  | { readonly kind: "admin"; readonly returnTo: string };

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

const originHiddenEntries = (
  origin: ActionOrigin,
): readonly (readonly [string, string])[] =>
  origin.kind === "delivery"
    ? compact<readonly [string, string]>([
        ["date", origin.date],
        origin.selectedDate ? ["selectedDate", origin.selectedDate] : null,
      ])
    : [["returnTo", origin.returnTo]];

const AllocationTransitionForm = ({
  children,
  className,
  origin,
}: {
  readonly children: Child;
  readonly className?: string | undefined;
  readonly origin: ActionOrigin;
}) => (
  <AdminPostForm
    action={adminPath(
      origin.kind === "delivery"
        ? "deliveriesStock"
        : "stockAllocationTransition",
      {},
    )}
    class={className}
    layout="inline"
  >
    {hiddenInputs(originHiddenEntries(origin))}
    {children}
  </AdminPostForm>
);

const singleFormFor = (
  origin: ActionOrigin,
  row: AllocationActionRow,
  event: StockAllocationEvent,
  allowed: boolean,
): JSX.Element | null => {
  if (!allowed) return null;
  const label = t(`stock.allocation.event.${event}`);
  if (origin.kind === "admin" && event === "mark_lost") {
    const href = withReturnUrl(
      adminPath("stockAllocationMarkLost", { id: row.id }),
      origin.returnTo,
    );
    return (
      <span class="danger-action">
        <ActionButton href={href} icon={CONTROLS[event].icon} variant="danger">
          {label}
        </ActionButton>
      </span>
    );
  }
  const delivery = origin.kind === "delivery";
  return (
    <AllocationTransitionForm
      className={delivery ? "delivery-stock-action" : undefined}
      origin={origin}
    >
      {hiddenInputs([
        ["allocationId", String(row.id)],
        [REVISION_FIELD, String(row.revision)],
        ["event", event],
      ])}
      {delivery ? (
        <button type="submit">{label}</button>
      ) : (
        <SubmitButton icon={CONTROLS[event].icon}>{label}</SubmitButton>
      )}
    </AllocationTransitionForm>
  );
};

const bulkFormFor = (
  origin: ActionOrigin,
  eligible: readonly AllocationActionRow[],
  event: StockAllocationEvent,
): JSX.Element | null => {
  if (eligible.length < 2) return null;
  const label = bulkLabel(event, eligible.length);
  if (label === null) return null;
  const batch = eligible.slice(0, MAX_TRANSITION_TARGETS);
  return (
    <AllocationTransitionForm origin={origin}>
      {hiddenInputs([
        ...batch.map(({ id, revision }): readonly [string, string] => [
          "target",
          `${id}:${revision}`,
        ]),
        ["event", event],
      ])}
      <SubmitButton icon={CONTROLS[event].icon}>{label}</SubmitButton>
    </AllocationTransitionForm>
  );
};

const renderActions = <Row extends AllocationActionRow>(
  origin: ActionOrigin,
  rows: Row | readonly Row[],
  allowsEvent: (row: Row, event: StockAllocationEvent) => boolean,
): JSX.Element => {
  const forms =
    "status" in rows
      ? compact(
          STOCK_ALLOCATION_MACHINE.eventsFrom(rows.status).map((event) =>
            singleFormFor(origin, rows, event, allowsEvent(rows, event)),
          ),
        )
      : ACTIVE_ALLOCATION_STATUSES.flatMap((status) => {
          const matching = rows.filter((row) => row.status === status);
          if (matching.length < 2) return [];
          return compact(
            STOCK_ALLOCATION_MACHINE.eventsFrom(status).map((event) =>
              bulkFormFor(
                origin,
                matching.filter((row) => allowsEvent(row, event)),
                event,
              ),
            ),
          );
        });
  return origin.kind === "delivery" || forms.length === 0 ? (
    Fragment({ children: forms })
  ) : (
    <div class="actions">{forms}</div>
  );
};

export const allocationActions = (
  input: AllocationActionsInput,
): JSX.Element => {
  if (isReadOnly()) return new SafeHtml("");
  return "date" in input
    ? renderActions(
        {
          date: input.date,
          kind: "delivery",
          selectedDate: input.selectedDate,
        },
        input.rows,
        rowAllowsDeliveryEvent,
      )
    : renderActions(
        { kind: "admin", returnTo: input.returnTo },
        input.rows,
        () => true,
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
