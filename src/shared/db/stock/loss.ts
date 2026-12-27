/** Loss preview reads and drift-checked `mark_lost` writes. */

import { pick } from "@std/collections/pick";
import * as v from "valibot";
import { hmacHashSync } from "#crypto/hashing.ts";
import { constantTimeEqual } from "#crypto/utils.ts";
import { logActivities } from "#db/activity-log.ts";
import { attendeeNames } from "#db/attendees/queries.ts";
import { withTransaction } from "#db/client.ts";
import { readBatchOn, readBatchPrimary } from "#db/read.ts";
import {
  type Expr,
  idAmong,
  notEqual,
  type SelectedIds,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { liveHoldRows } from "#db/stock/hold-reads.ts";
import { warehouseReads } from "#db/stock/holds.ts";
import { movementWrite } from "#db/stock/movement-writes.ts";
import {
  bookingClaims,
  reservationFields,
} from "#db/stock/reservation-command.ts";
import { ownerBookingFields } from "#db/stock/reservation-orders.ts";
import { allocationOwners, reservedUnits } from "#db/stock/reservations.ts";
import { update } from "#db/write.ts";
import { byId, requiredMapValue, uniqueBy } from "#fp";
import type { BookingPeriod } from "#shared/booking-timing.ts";
import { nowIso } from "#shared/now.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import { nameActivity } from "#shared/rest/record.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { statusChangeOf } from "#shared/stock/items.ts";
import {
  analyzeLossImpact,
  type LossAllocationRow,
  type LossHold,
  lossPreviewMessage,
} from "#shared/stock/loss-impact.ts";
import {
  ActiveAllocationStatusSchema,
  STOCK_ALLOCATION_MACHINE,
  STOCK_ITEM_MACHINE,
} from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_ACTIVITY_NAME,
  type TrackingMode,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

const targetQuery = (attendeeId: number, bookingId: number, id: number) =>
  bookingClaims(attendeeId, bookingId, id).select((r) => ({
    id: r.id,
    itemName: r.stockItem.name,
    itemQuantity: r.stockItem.quantity,
    itemRevision: r.stockItem.revision,
    itemSku: r.stockItem.sku,
    quantity: r.quantity,
    revision: r.revision,
    status: r.status,
    stockItemId: r.stockItemId,
    trackingMode: r.stockItem.trackingMode,
  }));

const excludeSelf =
  (excludeId: number) => (row: { readonly id: Expr<number> }) =>
    notEqual(row.id, excludeId);

const activeQuery = (stockItemId: SelectedIds, excludeId: number) =>
  reservedUnits()
    .where((row) => [idAmong(row.stockItemId, stockItemId)])
    .where(excludeSelf(excludeId))
    .pick("id", "firstDay", "lastDay", "quantity", "status");

const shownOrdersQuery = (ids: readonly number[]) =>
  from(tables.stock_allocations, allocationOwners)
    .where({ id: ids })
    .select((r) => ({
      ...ownerBookingFields(r),
      attendeeId: r.listingAttendee.attendeeId,
      id: r.id,
    }));

const shownHoldsQuery = (ids: readonly number[]) =>
  from(tables.stock_holds).where({ id: ids }).pick("id", "heldFor");

const holdRowsFor = (stockItemId: SelectedIds, today: DateString) =>
  liveHoldRows(today, stockItemId).pick(
    "firstDay",
    "id",
    "lastDay",
    "quantity",
    "revision",
  );

const activeAndHolds = (
  stockItemId: SelectedIds,
  excludeId: number,
  today: DateString,
) =>
  [
    activeQuery(stockItemId, excludeId),
    holdRowsFor(stockItemId, today),
  ] as const;

type LossTarget = {
  readonly id: number;
  readonly itemName: string;
  readonly itemQuantity: number;
  readonly itemRevision: number;
  readonly itemSku: string;
  readonly quantity: number;
  readonly revision: number;
  readonly stockItemId: number;
  readonly trackingMode: TrackingMode;
};

type StoredLossRow = Omit<LossAllocationRow, "status"> & {
  readonly status: DecodedRowOf<"stock_allocations">["status"];
};

const toLossRow = (row: StoredLossRow): LossAllocationRow => ({
  ...pick(row, ["firstDay", "id", "lastDay", "quantity"]),
  status: v.parse(ActiveAllocationStatusSchema, row.status),
});

const signLossPreview = (
  target: LossTarget,
  active: readonly LossAllocationRow[],
  holds: readonly LossHold[],
  today: DateString,
) => {
  const impact = analyzeLossImpact({
    holds,
    item: {
      quantity: target.itemQuantity,
      sku: target.itemSku,
      trackingMode: target.trackingMode,
    },
    losingQuantity: target.quantity,
    remainingActive: active,
    today,
  });
  const message = lossPreviewMessage({
    impact,
    itemId: target.stockItemId,
    losingAllocationId: target.id,
    losingQuantity: target.quantity,
    losingRevision: target.revision,
    sku: target.itemSku,
    today,
  });
  return { impact, previewToken: hmacHashSync(`stock-loss:${message}`) };
};

const toPreview = (
  target: LossTarget,
  { impact, previewToken }: ReturnType<typeof signLossPreview>,
) => ({
  affectedHolds: impact.affectedHolds,
  affectedOrders: impact.affectedOrders,
  affectedRanges: impact.affectedRanges,
  afterSupply: impact.afterSupply,
  beforeSupply: impact.beforeSupply,
  lostQuantity: target.quantity,
  pastOrders: impact.pastOrders,
  previewToken,
  reservationId: target.id,
  revision: target.revision,
  sku: target.itemSku,
  stockItemId: target.stockItemId,
  undatedOrders: impact.undatedOrders,
});

const loadPreview = async (
  attendeeId: number,
  bookingId: number,
  reservationId: number,
) => {
  const today = todayDateInTz(settingsRead.timezone);
  const targetItemIds = bookingClaims(attendeeId, bookingId, reservationId)
    .as("targetClaim")
    .where({ status: "checked_out" })
    .values((r) => r.stockItemId);
  const [[target], active, holds] = await readBatchPrimary([
    targetQuery(attendeeId, bookingId, reservationId),
    ...activeAndHolds(targetItemIds, reservationId, today),
  ]);
  if (target?.status !== "checked_out") return null;
  return {
    signed: signLossPreview(target, active.map(toLossRow), holds, today),
    target,
  };
};

type LoadedPreview = NonNullable<Awaited<ReturnType<typeof loadPreview>>>;

const withLossPreview =
  <T>(project: (loaded: LoadedPreview) => T | Promise<T>) =>
  async (attendeeId: number, bookingId: number, reservationId: number) => {
    const loaded = await loadPreview(attendeeId, bookingId, reservationId);
    return loaded ? project(loaded) : ("refused" as const);
  };

/** Read a PII-free loss impact preview for the admin JSON API. */
export const reviewLoss = withLossPreview(({ signed, target }) =>
  toPreview(target, signed),
);

export type LossOrderView = BookingPeriod & {
  readonly attendeeId: number;
  readonly attendeeName: string;
  readonly listingName: string;
  readonly quantity: number;
  readonly status: LossAllocationRow["status"];
};

export type LossHoldView = {
  readonly firstDay: DateString;
  readonly heldFor: string;
  readonly lastDay: DateString;
  readonly quantity: number;
};

export type LossPagePreview = Omit<
  Exclude<Awaited<ReturnType<typeof reviewLoss>>, "refused">,
  "affectedHolds" | "affectedOrders" | "pastOrders" | "undatedOrders"
> & {
  readonly affectedHolds: readonly LossHoldView[];
  readonly affectedOrders: readonly LossOrderView[];
  readonly booking: BookingPeriod & { readonly listingName: string };
  readonly bookingId: number;
  readonly itemName: string;
  readonly pastOrders: readonly LossOrderView[];
  readonly trackingMode: TrackingMode;
  readonly undatedOrders: readonly LossOrderView[];
};

/** Read the confirmation page preview, fetching and decrypting displayed rows. */
export const reviewLossForPage = (
  attendeeId: number,
  bookingId: number,
  reservationId: number,
): Promise<LossPagePreview | "refused"> =>
  withLossPreview(async ({ signed, target }) => {
    const { impact } = signed;
    const shownIds = [
      ...impact.affectedOrders,
      ...impact.undatedOrders,
      ...impact.pastOrders,
    ].map((r) => r.id);
    const holdIds = impact.affectedHolds.map((h) => h.id);
    const [shownRows, holdRows] = await readBatchPrimary([
      shownOrdersQuery([target.id, ...shownIds]),
      shownHoldsQuery(holdIds),
    ]);
    const shownById = byId(shownRows);
    const targetBooking = requiredMapValue(shownById, target.id);
    const otherRows = shownIds.map((id) => requiredMapValue(shownById, id));
    const contacts = uniqueBy((r: (typeof otherRows)[number]) => r.attendeeId)(
      otherRows,
    ).map((r) => ({ id: r.attendeeId, piiBlob: r.piiBlob }));
    const names = contacts.length
      ? await attendeeNames(contacts, await requireRequestPrivateKey())
      : new Map<number, string>();
    const holdsById = byId(holdRows);
    const hydrate = (rows: readonly LossAllocationRow[]): LossOrderView[] =>
      rows.map(({ id, quantity, status }) => {
        const { attendeeId, date, endAt, listingName, startAt } =
          requiredMapValue(shownById, id);
        return {
          attendeeId,
          attendeeName: requiredMapValue(names, attendeeId),
          date,
          endAt,
          listingName,
          quantity,
          startAt,
          status,
        };
      });
    return {
      ...toPreview(target, signed),
      affectedHolds: impact.affectedHolds.map((h) => ({
        firstDay: h.firstDay,
        heldFor: requiredMapValue(holdsById, h.id).heldFor,
        lastDay: h.lastDay,
        quantity: h.quantity,
      })),
      affectedOrders: hydrate(impact.affectedOrders),
      booking: {
        date: targetBooking.date,
        endAt: targetBooking.endAt,
        listingName: targetBooking.listingName,
        startAt: targetBooking.startAt,
      },
      bookingId,
      itemName: target.itemName,
      pastOrders: hydrate(impact.pastOrders),
      trackingMode: target.trackingMode,
      undatedOrders: hydrate(impact.undatedOrders),
    };
  })(attendeeId, bookingId, reservationId);

const writeLostStock = (
  tx: Parameters<Parameters<typeof withTransaction>[0]>[0],
  target: LossTarget,
  nextStatus: "lost",
  afterSupply: number,
) => {
  const allocWrite = update(tables.stock_allocations, {
    revision: target.revision + 1,
    status: nextStatus,
    updatedAt: nowIso(),
  })
    .where({
      id: target.id,
      revision: target.revision,
      status: "checked_out",
    })
    .returning(...reservationFields);
  const missingStatus = requireValue(
    STOCK_ITEM_MACHINE.moves.checked_out.report_missing,
    "Missing checked_out report_missing move",
  );
  return target.trackingMode === UNIT_TRACKING_MODE
    ? readBatchOn(tx, [
        allocWrite,
        update(tables.stock_items, {
          revision: target.itemRevision + 1,
          status: missingStatus,
        })
          .where({
            id: target.stockItemId,
            revision: target.itemRevision,
            status: "checked_out",
          })
          .returning("id"),
        movementWrite(
          { id: target.stockItemId, status: missingStatus },
          statusChangeOf({ status: "checked_out" }),
        ),
      ])
    : readBatchOn(tx, [
        allocWrite,
        update(tables.stock_items, {
          quantity: afterSupply,
          revision: target.itemRevision + 1,
        })
          .where({ id: target.stockItemId, revision: target.itemRevision })
          .returning("id"),
      ]);
};

/** Commit `mark_lost` atomically only when the reviewed preview token still matches. */
export const markLost = (
  attendeeId: number,
  bookingId: number,
  reservationId: number,
  revision: number,
  expectedPreviewToken: string,
) =>
  withTransaction(async (tx) => {
    const initial = await warehouseReads(tx, [
      targetQuery(attendeeId, bookingId, reservationId),
    ]);
    if (!initial.ok) return initial.error;
    const [target] = initial.value[0];
    const nextStatus = target
      ? STOCK_ALLOCATION_MACHINE.moveOrRefusal(target.status, "mark_lost")
      : "refused";
    if (!target || target.revision !== revision || nextStatus !== "lost") {
      return "refused" as const;
    }
    const today = todayDateInTz(settingsRead.timezone);
    const [active, holds] = await readBatchOn(
      tx,
      activeAndHolds([target.stockItemId], target.id, today),
    );
    const { impact, previewToken } = signLossPreview(
      target,
      active.map(toLossRow),
      holds,
      today,
    );
    if (!constantTimeEqual(previewToken, expectedPreviewToken)) {
      return "loss_preview_changed" as const;
    }
    const [rows, updatedItems] = await writeLostStock(
      tx,
      target,
      nextStatus,
      impact.afterSupply,
    );
    const [root] = firstOf(rows, "Missing lost reservation row");
    firstOf(updatedItems, "Missing updated stock item row");
    await logActivities(
      [
        {
          message: nameActivity(
            STOCK_ITEM_ACTIVITY_NAME,
            target.itemName,
            `marked lost from booking #${bookingId} × ${target.quantity}`,
          ),
        },
      ],
      tx,
    );
    return {
      name: target.itemName,
      root,
      rows,
      warnings: impact.warning === null ? [] : [impact.warning],
    };
  });
