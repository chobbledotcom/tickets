// effects: pure

import type {
  ItemAllocationView,
  StockAllocationMarkLostReady,
} from "#db/stock/allocations/reads.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import { type Child, Fragment, SafeHtml } from "#jsx/jsx-runtime.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { formatDateLabel, formatDateRangeLabel } from "#shared/date-labels.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { withReturnUrl } from "#shared/return-url-field.tsx";
import type { LossAffectedRange } from "#shared/stock/allocations/loss-impact.ts";
import {
  type AllocationTransitionTarget,
  MAX_TRANSITION_TARGETS,
} from "#shared/stock/allocations/wire.ts";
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
  allocationDateText,
  attendeeStockHref,
} from "#templates/admin/stock/shared.tsx";
import { ParagraphLink } from "#templates/admin/writable-only.tsx";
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
  readonly checkoutBlocked?: boolean;
  readonly locationId: number;
  readonly locationPath: string;
  readonly status: StockAllocationStatus;
};

export type DeliveryActionRow = AllocationActionRow & {
  readonly allowedEvents: readonly DeliveryAllocationEvent[];
};

type DeliveryContext = {
  readonly date: string;
  readonly selectedDate?: string | null | undefined;
};

type AllocationActionsInput =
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

const bulkLabel = (bulk: BulkKeys, total: number): string =>
  total > MAX_TRANSITION_TARGETS
    ? t(bulk.batchKey, { limit: MAX_TRANSITION_TARGETS, total })
    : t(bulk.allKey, { count: total });

const originHiddenEntries = (
  origin: ActionOrigin,
): readonly (readonly [string, string])[] =>
  origin.kind === "delivery"
    ? compact<readonly [string, string]>([
        ["date", origin.date],
        origin.selectedDate ? ["selectedDate", origin.selectedDate] : null,
      ])
    : [["returnTo", origin.returnTo]];

const returnBinLabel = (paths: readonly string[]): string => {
  const distinct = [...new Set(paths)];
  return distinct.length === 1
    ? t("stock.allocation.return_to_bin", { path: distinct[0] })
    : t("stock.allocation.return_to_bins", { paths: distinct.join(", ") });
};

const AllocationTransitionForm = ({
  children,
  origin,
}: {
  readonly children: Child;
  readonly origin: ActionOrigin;
}) => (
  <AdminPostForm
    action={adminPath(
      origin.kind === "delivery"
        ? "deliveriesStock"
        : "stockAllocationTransition",
      {},
    )}
    layout="inline"
  >
    {hiddenInputs(originHiddenEntries(origin))}
    {children}
  </AdminPostForm>
);

const AllocationActionForm = ({
  button,
  event,
  fields,
  origin,
  returnPaths,
}: {
  readonly button: JSX.Element;
  readonly event: StockAllocationEvent;
  readonly fields: readonly (readonly [string, string])[];
  readonly origin: ActionOrigin;
  readonly returnPaths: readonly string[];
}): JSX.Element => (
  <AllocationTransitionForm origin={origin}>
    {hiddenInputs([...fields, ["event", event]])}
    {button}
    {event === "return" && (
      <span class="small"> {returnBinLabel(returnPaths)}</span>
    )}
  </AllocationTransitionForm>
);

const singleFormFor = (
  origin: ActionOrigin,
  row: AllocationActionRow,
  event: StockAllocationEvent,
  allowed: boolean,
): JSX.Element | null => {
  if (event === "check_out" && row.checkoutBlocked) return null;
  if (!allowed) return null;
  const label = t(`stock.allocation.event.${event}`);
  if (origin.kind === "admin" && event === "mark_lost") {
    const href = withReturnUrl(
      adminPath("stockAllocationMarkLost", { id: row.id }),
      origin.returnTo,
    );
    return (
      <ActionButton href={href} icon={CONTROLS[event].icon} variant="danger">
        {label}
      </ActionButton>
    );
  }
  const fields: readonly (readonly [string, string])[] = [
    ["allocationId", String(row.id)],
    [REVISION_FIELD, String(row.revision)],
    ...(event === "return"
      ? ([
          ["expectedLocationId", String(row.locationId)],
          ["expectedLocationPath", row.locationPath],
        ] as const)
      : []),
  ];
  const button =
    origin.kind === "delivery" ? (
      <button type="submit">{label}</button>
    ) : (
      <SubmitButton icon={CONTROLS[event].icon}>{label}</SubmitButton>
    );
  return (
    <AllocationActionForm
      button={button}
      event={event}
      fields={fields}
      origin={origin}
      returnPaths={[row.locationPath]}
    />
  );
};

const bulkFormFor = (
  origin: ActionOrigin,
  eligible: readonly AllocationActionRow[],
  event: StockAllocationEvent,
  bulk: BulkKeys,
): JSX.Element | null => {
  if (eligible.length < 2) return null;
  const label = bulkLabel(bulk, eligible.length);
  const batch = eligible.slice(0, MAX_TRANSITION_TARGETS);
  const fields: readonly (readonly [string, string])[] = [
    ...batch.map(({ id, revision }): readonly [string, string] => [
      "target",
      `${id}:${revision}`,
    ]),
    ...(event === "return"
      ? batch.map(
          ({ id, locationId, locationPath }): readonly [string, string] => [
            "targetLocation",
            JSON.stringify([id, locationId, locationPath]),
          ],
        )
      : []),
  ];
  return (
    <AllocationActionForm
      button={<SubmitButton icon={CONTROLS[event].icon}>{label}</SubmitButton>}
      event={event}
      fields={fields}
      origin={origin}
      returnPaths={batch.map((row) => row.locationPath)}
    />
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
            STOCK_ALLOCATION_MACHINE.eventsFrom(status).map((event) => {
              const { bulk } = CONTROLS[event];
              return bulk === null
                ? null
                : bulkFormFor(
                    origin,
                    matching.filter((row) => allowsEvent(row, event)),
                    event,
                    bulk,
                  );
            }),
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

const lossRangeDatesLabel = (range: LossAffectedRange): string => {
  if (range.startDay === null) return t("stock.allocation.undated");
  if (range.endDay === null) {
    return t("stock.allocation.mark_lost_from_today", {
      day: formatDateLabel(range.startDay),
    });
  }
  return formatDateRangeLabel(range.startDay, range.endDay);
};

const MarkLostOrderList = ({
  orders,
}: {
  readonly orders: readonly ItemAllocationView[];
}) => (
  <ul>
    {orders.map((order) => (
      <li>
        <a href={attendeeStockHref(order.attendeeId)}>{order.attendeeName}</a>
        {" — "}
        {order.listingName} ×{order.quantity} (
        {allocationDateText(order) || t("stock.allocation.undated")})
      </li>
    ))}
  </ul>
);

/** Server-rendered confirmation page before permanently marking stock lost. */
export const stockAllocationMarkLostPage = (
  preview: StockAllocationMarkLostReady,
  session: AdminSession,
  returnTo: string,
  error?: string,
): string => {
  const { affectedOrders, allocation: row, impact, pastOrders } = preview;
  return ConfirmPage({
    action: adminPath("stockAllocationMarkLost", { id: row.id }),
    buttonText: t("stock.allocation.mark_lost_button"),
    children: (
      <>
        <h2>{t("stock.allocation.mark_lost_upcoming_heading")}</h2>
        {impact.affectedRanges.length === 0 ? (
          <p>{t("stock.allocation.mark_lost_no_upcoming")}</p>
        ) : (
          <ul>
            {impact.affectedRanges.map((range) => (
              <li>
                {t("stock.allocation.mark_lost_shortage_change", {
                  after: range.afterShortage,
                  before: range.beforeShortage,
                  dates: lossRangeDatesLabel(range),
                  demand: range.demand,
                })}
              </li>
            ))}
          </ul>
        )}
        {impact.affectedHolds.length > 0 && (
          <>
            <h3>{t("stock.allocation.mark_lost_affected_holds")}</h3>
            <ul>
              {impact.affectedHolds.map((hold) => (
                <li>
                  {t("stock.allocation.mark_lost_hold", {
                    first: formatDateLabel(hold.firstDay),
                    id: hold.id,
                    last: formatDateLabel(hold.lastDay),
                    quantity: hold.quantity,
                  })}
                </li>
              ))}
            </ul>
          </>
        )}
        {affectedOrders.length > 0 && (
          <>
            <h3>{t("stock.allocation.mark_lost_affected_orders")}</h3>
            <MarkLostOrderList orders={affectedOrders} />
          </>
        )}
        {preview.undatedOrders.length > 0 && (
          <>
            <h3>{t("stock.allocation.mark_lost_undated")}</h3>
            <MarkLostOrderList orders={preview.undatedOrders} />
          </>
        )}
        {pastOrders.length > 0 && (
          <>
            <h3>{t("stock.allocation.mark_lost_past_heading")}</h3>
            <p class="small">{t("stock.allocation.mark_lost_past_note")}</p>
            <MarkLostOrderList orders={pastOrders} />
          </>
        )}
        <ParagraphLink href={returnTo}>{t("common.cancel")}</ParagraphLink>
      </>
    ),
    confirm: {
      args: { name: escapeHtml(row.itemName), sku: escapeHtml(row.sku) },
      key: "stock.allocation.mark_lost_confirm",
    },
    confirmName: false,
    danger: true,
    error,
    heading: t("stock.allocation.mark_lost_heading"),
    hiddenFields: {
      previewToken: preview.previewToken,
      [REVISION_FIELD]: String(row.revision),
    },
    label: "",
    name: "",
    note:
      row.trackingMode === UNIT_TRACKING_MODE
        ? { key: "stock.allocation.mark_lost_unit_impact" }
        : {
            args: {
              current: impact.beforeSupply,
              quantity: row.quantity,
              remaining: impact.afterSupply,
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
