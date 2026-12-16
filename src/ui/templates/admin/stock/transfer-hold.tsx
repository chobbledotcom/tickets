// effects: pure
/** Confirmation and order-selection page for transferring a manual hold
 *  on a stock item directly to a named customer order. */

import type {
  TransferHoldBookingView,
  TransferHoldItemView,
} from "#db/stock/transfer-hold-reads.ts";
import { t } from "#i18n";
import { adminPath } from "#shared/admin-surface.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { REVISION_FIELD } from "#shared/stock/revision.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { TableOrEmpty } from "#templates/admin/stock/link-section.tsx";
import { allocationDateText } from "#templates/admin/stock/shared.tsx";
import { ParagraphLink } from "#templates/admin/writable-only.tsx";
import { ActionButton, SubmitButton } from "#templates/components/actions.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { KeyValueList, Panel } from "#templates/components/dashboard.tsx";
import {
  propertyColumns,
  translatedTableColumn,
} from "#templates/components/translated-table-column.ts";
import type { AdminSession } from "#types";

/** Build the GET URL for reviewing one item's manual-hold transfer to an order. */
export const transferHoldReviewHref = (params: {
  readonly attendeeId: number;
  readonly itemId: number;
  readonly listingAttendeeId: number;
  readonly returnTo?: string | undefined;
}): string => {
  const query = new URLSearchParams({
    attendeeId: String(params.attendeeId),
    listingAttendeeId: String(params.listingAttendeeId),
    ...(params.returnTo ? { returnTo: params.returnTo } : {}),
  });
  return `${adminPath("stockItemTransferHold", { id: params.itemId })}?${query.toString()}`;
};

const dateLabelOf = (booking: TransferHoldBookingView): string =>
  allocationDateText(booking) || t("stock.allocation.undated");

const TransferConfirmPanel = ({
  booking,
  idempotencyKey,
  item,
  returnTo,
}: {
  readonly booking: TransferHoldBookingView;
  readonly idempotencyKey: string;
  readonly item: TransferHoldItemView;
  readonly returnTo: string;
}) => {
  const isUnit = item.trackingMode === UNIT_TRACKING_MODE;
  const hidden: readonly (readonly [string, string])[] = [
    ["kind", "transfer_hold"],
    [REVISION_FIELD, String(item.revision)],
    ["attendeeId", String(booking.attendeeId)],
    ["listingAttendeeId", String(booking.listingAttendeeId)],
    ["expectedOrderQuantity", String(booking.orderQuantity)],
    ["expectedDated", booking.window === null ? "0" : "1"],
    ...(booking.window === null
      ? []
      : ([
          ["expectedStartDay", booking.window.startDay],
          ["expectedEndDay", booking.window.endDay],
        ] as const)),
    ["idempotencyKey", idempotencyKey],
    ["returnUrl", returnTo],
    ...(isUnit ? ([["quantity", "1"]] as const) : []),
  ];
  const summaryRows: readonly (readonly [string, string])[] = [
    ["stock.item.sku", item.sku],
    ["common.name", item.name],
    ["stock.item.location", item.locationPath],
    ["terms.attendee", booking.attendeeName],
    ["terms.listing", `${booking.listingName} ×${booking.orderQuantity}`],
    ["stock.allocation.dates", dateLabelOf(booking)],
  ];
  return (
    <Panel title={t("stock.allocation.transfer_hold_heading")}>
      <p>{t("stock.allocation.transfer_hold_explain")}</p>
      <KeyValueList
        items={summaryRows.map(([key, value]) => ({ label: t(key), value }))}
      />
      <AdminPostForm
        action={adminPath("stockItemTransferHold", { id: item.id })}
        layout="sections"
      >
        {hiddenInputs(hidden)}
        {isUnit ? (
          <p>
            <strong>{t("stock.item.quantity")}:</strong> 1
          </p>
        ) : (
          <label for="transfer-hold-qty">
            {t("stock.item.quantity")}
            <input
              id="transfer-hold-qty"
              max={String(item.quantity)}
              min="1"
              name="quantity"
              required
              type="number"
              value="1"
            />
          </label>
        )}
        <label for="transfer-hold-kit">
          <input
            checked={item.hasRequiredKit}
            id="transfer-hold-kit"
            name="includeKit"
            type="checkbox"
            value="1"
          />
          {t("stock.allocation.include_kit")}
        </label>
        <div class="actions">
          <SubmitButton icon="arrow-right">
            {t("stock.allocation.transfer_hold_confirm")}
          </SubmitButton>
          <a href={returnTo}>{t("common.cancel")}</a>
        </div>
      </AdminPostForm>
    </Panel>
  );
};

const TransferPickOrderPanel = ({
  bookings,
  item,
  returnTo,
}: {
  readonly bookings: readonly TransferHoldBookingView[];
  readonly item: TransferHoldItemView;
  readonly returnTo: string;
}) => {
  const table = defineTable<TransferHoldBookingView>([
    ...propertyColumns([
      ["terms.attendee", "attendeeName"],
      ["terms.listing", "listingName"],
      ["stock.item.quantity", "orderQuantity"],
    ]),
    translatedTableColumn("stock.allocation.dates", dateLabelOf),
    translatedTableColumn("stock.allocation.actions", (row) => (
      <ActionButton
        href={transferHoldReviewHref({
          attendeeId: row.attendeeId,
          itemId: item.id,
          listingAttendeeId: row.listingAttendeeId,
          returnTo,
        })}
        icon="arrow-right"
      >
        {t("stock.allocation.transfer_hold_review")}
      </ActionButton>
    )),
  ]);
  return (
    <Panel title={t("stock.allocation.transfer_hold_pick_heading")}>
      <p>
        {t("stock.allocation.transfer_hold_pick_intro", {
          name: item.name,
          sku: item.sku,
        })}
      </p>
      <TableOrEmpty
        emptyKey="stock.allocation.transfer_hold_no_orders"
        rows={bookings}
        table={table}
      />
      <ParagraphLink href={returnTo}>{t("common.cancel")}</ParagraphLink>
    </Panel>
  );
};

export type TransferHoldPageProps = {
  readonly error?: string | undefined;
  readonly item: TransferHoldItemView;
  readonly returnTo: string;
  readonly session: AdminSession;
} & (
  | {
      readonly booking: TransferHoldBookingView;
      readonly idempotencyKey: string;
      readonly kind: "confirm";
    }
  | {
      readonly bookings: readonly TransferHoldBookingView[];
      readonly kind: "pick";
    }
);

/** Manual-hold transfer page: either the order picker from item Overview or the
 *  confirmation screen showing SKU, customer, order line, and dates. */
export const stockItemTransferHoldPage = (
  props: TransferHoldPageProps,
): string =>
  renderAdminPageSpec({
    body:
      props.kind === "confirm" ? (
        <TransferConfirmPanel
          booking={props.booking}
          idempotencyKey={props.idempotencyKey}
          item={props.item}
          returnTo={props.returnTo}
        />
      ) : (
        <TransferPickOrderPanel
          bookings={props.bookings}
          item={props.item}
          returnTo={props.returnTo}
        />
      ),
    flash: { error: props.error },
    route: "stockItemTransferHold",
    session: props.session,
    title: t("stock.allocation.transfer_hold_title"),
  });
