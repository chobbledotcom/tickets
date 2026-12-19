// effects: pure
/** The parts that the stock location pages and the stock item pages share. */

import * as v from "valibot";
import { t } from "#i18n";
import { type Child, SafeHtml } from "#jsx/jsx-runtime.ts";
import type { AdminRecordDestinationId } from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface.ts";
import {
  formatDateLongLabel,
  formatDateRangeLabel,
} from "#shared/date-labels.ts";
import { getFlash } from "#shared/flash-context.ts";
import type { Field } from "#shared/forms/field.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import type { FieldValues } from "#shared/forms/values.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { requireValue } from "#shared/required-value.ts";
import type {
  ReviewedOrderFacts,
  StockBookingDates,
} from "#shared/stock/allocations/rules.ts";
import type {
  StockItemEvent,
  StockItemStatus,
  StockLocationStatus,
} from "#shared/stock/machines.ts";
import { PositiveWholeNumber } from "#shared/stock/primitives.ts";
import { REVISION_FIELD } from "#shared/stock/revision.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import { recordEditPanel } from "#templates/admin/admin-page.tsx";
import {
  groupedRecordFields,
  recordLinkColumn,
} from "#templates/admin/resource-pages.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import {
  type KeyValueItem,
  KeyValueList,
  Panel,
  RecordSheet,
  type StatItem,
  StatStrip,
} from "#templates/components/dashboard.tsx";
import { catalogLabel } from "#templates/fields/picklist-options.ts";

export const itemStatusWord = catalogLabel("stock.item_status");
export const locationKindWord = catalogLabel("stock.location_kind");
export const locationStatusWord = catalogLabel("stock.location_status");

export const attendeeStockHref = (attendeeId: number): string =>
  adminPath(isReadOnly() ? "attendee" : "attendeeStock", { attendeeId });

export const allocationDateText = ({
  endAt,
  listingDate,
  startAt,
}: StockBookingDates): string =>
  startAt
    ? formatDateRangeLabel(startAt, endAt)
    : listingDate
      ? formatDateLongLabel(listingDate)
      : "";

/** Hidden inputs binding a reviewed assignment or hold transfer to the
 *  customer, booking line, reviewed dates/quantity, and replay key. */
export const reviewedOrderHiddenInputs = (
  kind: "assign" | "transfer_hold",
  idempotencyKey: string,
  order: ReviewedOrderFacts,
  extra: readonly (readonly [string, string])[] = [],
): JSX.Element => (
  <>
    {hiddenInputs([
      ["kind", kind],
      ["attendeeId", String(order.attendeeId)],
      ["listingAttendeeId", String(order.listingAttendeeId)],
      ["expectedOrderQuantity", String(order.orderQuantity)],
      ["expectedDated", order.window === null ? "0" : "1"],
      ...(order.window === null
        ? []
        : ([
            ["expectedStartDay", order.window.startDay],
            ["expectedEndDay", order.window.endDay],
          ] as const)),
      ["idempotencyKey", idempotencyKey],
      ...extra,
    ])}
  </>
);

const OverloadedBins = v.array(v.tuple([PositiveWholeNumber, v.string()]));

/** A return can put a parent shelf over its limit even if the bin fits. */
export const ReturnLocations = (): JSX.Element | null => {
  const { result } = getFlash();
  if (!result) return null;
  const bins = v.safeParse(OverloadedBins, parseJsonOrNull(result));
  if (!bins.success) return null;
  return (
    <ul>
      {bins.output.map(([id, path]) => (
        <li>
          <a href={adminPath("stockLocation", { id })}>
            {t("stock.metrics.over_limit")}: {path}
          </a>
        </li>
      ))}
    </ul>
  );
};

export const stockNameColumn = (destination: "stockLocation" | "stockPool") =>
  recordLinkColumn(
    "common.name",
    destination,
    (row: { readonly id: number; readonly name: string }) => row.id,
    (row) => row.name,
  );

export const StockRecordSheet = ({
  action,
  children,
  details,
  name,
  stats = [],
  status,
}: {
  action?: Child;
  children: Child;
  details?: { items: readonly KeyValueItem[]; titleKey: string };
  name: string;
  stats?: readonly StatItem[];
  status?: { labelKey: string; value: string };
}): JSX.Element => (
  <RecordSheet
    className="stock-record"
    document={children}
    sidebar={
      <>
        <div class="record-sheet-identity">
          <h2>{name}</h2>
        </div>
        {action && <div class="record-sheet-actions">{action}</div>}
        <StatStrip
          items={[
            ...(status
              ? [{ label: t(status.labelKey), value: status.value }]
              : []),
            ...stats,
          ]}
        />
        {details && (
          <Panel title={t(details.titleKey)}>
            <KeyValueList items={details.items} />
          </Panel>
        )}
      </>
    }
  />
);

/** The section of a stock field. Each stock field names one. */
export const sectionOf = (field: Field): string =>
  requireValue(field.section, `${field.name} names no section`);

/** The fields as the pages draw them: one fieldset for each section that
 *  the fields name. The section of a field is the catalog key of its legend. */
export const sectionedFields = (
  fields: readonly Field[],
  values?: FieldValues,
): JSX.Element => groupedRecordFields(fields, sectionOf, values);

/** The revision that the page read, as a form sends it back. */
export const RevisionInput = ({ revision }: { revision: number | string }) => (
  <input name={REVISION_FIELD} type="hidden" value={revision} />
);

/** The Edit tab of a stock record. The hidden revision names the row that
 *  the page read, so a save from a stale page is refused. */
export const revisionEditPanel =
  <Id extends AdminRecordDestinationId>(route: Id) =>
  (
    row: { readonly id: number; readonly revision: number },
    error: string | undefined,
    submitted: FieldValues | undefined,
    fields: JSX.Element,
  ): JSX.Element =>
    recordEditPanel(route, t("common.save_changes"), { layout: "sections" })(
      row.id,
      error,
      <>
        <RevisionInput
          revision={{ revision: row.revision, ...submitted }[REVISION_FIELD]}
        />
        {fields}
      </>,
    );

type StatusRow<Status extends string> = {
  readonly id: number;
  readonly revision: number;
  readonly status: Status;
};

type StatusPanelProps =
  | {
      allowedEvents: readonly StockItemEvent[];
      kind: "item";
      row: StatusRow<StockItemStatus>;
    }
  | { kind: "location"; row: StatusRow<StockLocationStatus> };

const STATUS_PANEL = {
  location: {
    eventsFrom: STOCK_SYSTEM.machines.location.eventsFrom,
    route: "stockLocationStatus",
  },
} as const;

/** The status of a stock record, with one button for each event that the
 *  status takes. The form sends the revision that the page read. A status
 *  that takes no event shows no form. */
export const StatusPanel = (props: StatusPanelProps): JSX.Element => {
  const { kind, row } = props;
  if (isReadOnly()) return new SafeHtml("");
  const route =
    props.kind === "item" ? "stockItemStatus" : STATUS_PANEL.location.route;
  const events: readonly string[] =
    props.kind === "item"
      ? props.allowedEvents
      : STATUS_PANEL.location.eventsFrom(props.row.status);
  if (events.length === 0) return new SafeHtml("");
  return (
    <Panel title={t(`stock.${kind}.status`)}>
      <AdminPostForm
        action={adminPath(route, { id: row.id })}
        class="actions"
        layout="inline"
      >
        <RevisionInput revision={row.revision} />
        {events.map((event) => (
          <SubmitButton
            class="btn outline"
            icon="arrow-right"
            name="event"
            value={event}
          >
            {t(`stock.${kind}.event.${event}`)}
          </SubmitButton>
        ))}
      </AdminPostForm>
    </Panel>
  );
};
