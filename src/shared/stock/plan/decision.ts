// effects: pure
/** Only commitments for the chosen equipment and dates affect approval. */

import {
  fieldById,
  groupToMap,
  once,
  requiredMapValue,
  sameOn,
  sumOf,
} from "#fp";
import { t } from "#i18n";
import { itemAt } from "#shared/required-value.ts";
import { allocationOccupancySpans } from "#shared/stock/allocations/custody-calendar.ts";
import { reviewedDatesLabel } from "#shared/stock/allocations/date-label.ts";
import {
  type BookingWindow,
  bookingWindowsEqual,
  isWindowOverdueOn,
  windowsOverlap,
} from "#shared/stock/allocations/rules.ts";
import type { DemandLink } from "#shared/stock/forecast/demand.ts";
import { outsideOrderClaims } from "#shared/stock/holds.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";
import type {
  PlanBooking,
  PlanChangeDiff,
  PlanReviewFacts,
  ProposedPick,
} from "#shared/stock/plan/result.ts";
import { indexByBookingId } from "#shared/stock/plan/verify.ts";

type Comparison<Row> = {
  readonly key: (row: Row) => string;
  readonly kind: PlanChangeDiff["kind"];
  readonly label: (row: Row) => string;
  readonly same: (a: Row, b: Row) => boolean;
  readonly value: (row: Row) => string;
};

/** Compare domain values before any translation or format change. */
const changes = <Row>(
  before: readonly Row[],
  after: readonly Row[],
  { key, kind, label, same, value }: Comparison<Row>,
): PlanChangeDiff[] => {
  const index = (rows: readonly Row[]) =>
    new Map(rows.map((row) => [key(row), row] as const));
  const left = index(before);
  const right = index(after);
  const keys = [...new Set([...left.keys(), ...right.keys()])].toSorted();
  const show = (row: Row | undefined) => (row === undefined ? "—" : value(row));
  return keys.flatMap((id) => {
    const a = left.get(id);
    const b = right.get(id);
    if (a !== undefined && b !== undefined && same(a, b)) return [];
    const subject = label(a ?? requiredMapValue(right, id));
    return [{ detail: `${subject} · ${show(a)} → ${show(b)}`, kind }];
  });
};

const numbered = <Row>(
  kind: PlanChangeDiff["kind"],
  id: (row: Row) => number,
  same: Comparison<Row>["same"],
  value: Comparison<Row>["value"],
): Comparison<Row> => ({
  key: (row) => String(id(row)),
  kind,
  label: (row) => `#${id(row)}`,
  same,
  value,
});

const dated = <Row extends { readonly window: BookingWindow }>(
  kind: PlanChangeDiff["kind"],
  id: (row: Row) => number,
  fields: readonly (keyof Row)[],
  message: string,
  values: (row: Row) => Record<string, string | number>,
) => {
  const same = sameOn<Row>(...fields);
  return numbered<Row>(
    kind,
    id,
    (a, b) => same(a, b) && bookingWindowsEqual(a.window, b.window),
    (row) =>
      t(message, { ...values(row), dates: reviewedDatesLabel(row.window) }),
  );
};

const orderComparison = dated<PlanBooking>(
  "booking_changed",
  (row) => row.listingAttendeeId,
  ["attendeeId", "listingId", "quantity", "refunded"],
  "stock.plan.review.order",
  (row) => ({
    customer: row.attendeeId,
    listing: row.listingId,
    quantity: row.quantity,
    refunded: row.refunded ? t("common.yes") : t("common.no"),
  }),
);

type OrderWindows = ReadonlyMap<number, readonly PlanBooking["window"][]>;

const selectedWindows = (
  reviewed: PlanReviewFacts,
  picks: readonly ProposedPick[],
): OrderWindows => {
  const orders = indexByBookingId(reviewed.bookings);
  const fixed = reviewed.allocations.filter((row) =>
    orders.has(row.listingAttendeeId),
  );
  return groupToMap(
    (pick: ProposedPick) => pick.stockItemId,
    (pick) => requiredMapValue(orders, pick.listingAttendeeId).window,
  )([...picks, ...fixed]);
};

type Assignment = PlanReviewFacts["allocations"][number] & {
  readonly overdue: boolean;
};

const relevantAssignments = (facts: PlanReviewFacts, windows: OrderWindows) => {
  const orders = indexByBookingId(facts.bookings);
  return facts.allocations.flatMap((row): Assignment[] => {
    if (!orders.has(row.listingAttendeeId)) {
      const targets = windows.get(row.stockItemId);
      if (!targets) return [];
      const occupied = allocationOccupancySpans(row, facts.today);
      const overlaps = occupied.some((span) => {
        if (span.kind === "unbounded") return true;
        return targets.some((target) =>
          span.kind === "from"
            ? span.startDay < target.endDay
            : windowsOverlap(span, target),
        );
      });
      if (!overlaps) return [];
    }
    const overdue =
      row.status === "checked_out" &&
      isWindowOverdueOn(row.window, facts.today);
    return [{ ...row, overdue }];
  });
};

/** Several holds can cover the same item and dates. Names are private. */
const relevantHolds = (facts: PlanReviewFacts, windows: OrderWindows) => {
  const overlapping = facts.holds.filter((hold) =>
    windows
      .get(hold.stockItemId)
      ?.some((target) => windowsOverlap(hold.window, target)),
  );
  const groups = Map.groupBy(
    overlapping,
    (row) => `${row.stockItemId}:${row.window.startDay}:${row.window.endDay}`,
  );
  const total = sumOf((row: PlanReviewFacts["holds"][number]) => row.quantity);
  return Array.from(groups, ([key, rows]) => ({
    key,
    quantity: total(rows),
    row: itemAt(rows, 0, "A hold group must contain a hold"),
  }));
};

type ChosenItem = PlanReviewFacts["items"][number] & {
  readonly usable: boolean;
};

/** An automatic status change for a different date does not affect supply.
 *  A checkout without an order blocks every date. */
const chosenItems = (facts: PlanReviewFacts, ids: ReadonlySet<number>) => {
  const items = facts.items.filter((item) => ids.has(item.id));
  const away = outsideOrderClaims(items, facts.allocations);
  const unavailable = new Set(away.map((row) => row.stockItemId));
  return items.map(
    (item): ChosenItem => ({
      ...item,
      usable: isStockItemUsable(item) && !unavailable.has(item.id),
    }),
  );
};

const itemComparison = numbered<ChosenItem>(
  "item_changed",
  (row) => row.id,
  sameOn<ChosenItem>("sku", "poolId", "quantity", "trackingMode", "usable"),
  (row) =>
    [
      `${row.sku} ×${row.quantity}`,
      t(`stock.tracking_mode.${row.trackingMode}`),
      row.poolId === null
        ? t("stock.plan.review.no_pool")
        : `${t("stock.item.pool")} #${row.poolId}`,
      row.usable
        ? t("stock.pool.usable")
        : t(`stock.item_status.${row.status}`),
    ].join(", "),
);

const links = <Row extends { readonly quantityRequired: number }>(
  before: readonly Row[],
  after: readonly Row[],
  key: (row: Row) => string,
  label: (row: Row) => string,
) =>
  changes(before, after, {
    key,
    kind: "link_changed",
    label,
    same: (a, b) => a.quantityRequired === b.quantityRequired,
    value: (row) => `×${row.quantityRequired}`,
  });

const listingLinks = <Key extends "stockItemId" | "poolId">(
  before: readonly DemandLink<Key>[],
  after: readonly DemandLink<Key>[],
  target: Key,
  name: (id: number) => string,
) =>
  links(
    before,
    after,
    (link) => `${link.listingId}:${link[target]}`,
    (link) =>
      `${t("stock.item.listing")} #${link.listingId} · ${name(link[target])}`,
  );

/** The submitted picks are the choice, not the result of a second search. */
export const diffPlanReviewFacts = (
  reviewed: PlanReviewFacts,
  live: PlanReviewFacts,
  picks: readonly ProposedPick[],
): readonly PlanChangeDiff[] => {
  const windows = selectedWindows(reviewed, picks);
  const selected = new Set([
    ...windows.keys(),
    ...reviewed.itemLinks.map((link) => link.stockItemId),
    ...live.itemLinks.map((link) => link.stockItemId),
  ]);
  const kit = (facts: PlanReviewFacts) =>
    facts.kitLinks.filter(
      (link) => link.requiredInKit && selected.has(link.parentItemId),
    );
  const skus = once(() => fieldById("sku")([...reviewed.items, ...live.items]));
  const item = (id: number) => skus().get(id) ?? `#${id}`;
  return [
    ...changes(reviewed.bookings, live.bookings, orderComparison),
    ...changes(
      chosenItems(reviewed, selected),
      chosenItems(live, selected),
      itemComparison,
    ),
    ...changes(
      relevantAssignments(reviewed, windows),
      relevantAssignments(live, windows),
      dated<Assignment>(
        "allocation_changed",
        (row) => row.id,
        ["listingAttendeeId", "stockItemId", "quantity", "status", "overdue"],
        "stock.plan.review.assignment",
        (row) => ({
          order: row.listingAttendeeId,
          quantity: row.quantity,
          sku: item(row.stockItemId),
          status: row.overdue
            ? t("stock.plan.review.overdue")
            : t(`stock.allocation_status.${row.status}`),
        }),
      ),
    ),
    ...changes(relevantHolds(reviewed, windows), relevantHolds(live, windows), {
      key: (hold) => hold.key,
      kind: "hold_changed",
      label: ({ row }) =>
        `${item(row.stockItemId)} (${reviewedDatesLabel(row.window)})`,
      same: (a, b) => a.quantity === b.quantity,
      value: (hold) => `×${hold.quantity}`,
    }),
    ...listingLinks(reviewed.itemLinks, live.itemLinks, "stockItemId", item),
    ...listingLinks(
      reviewed.poolLinks,
      live.poolLinks,
      "poolId",
      (id) => `${t("stock.item.pool")} #${id}`,
    ),
    ...links(
      kit(reviewed),
      kit(live),
      (link) => `${link.parentItemId}:${link.accessoryItemId}`,
      (link) => `${item(link.parentItemId)} · ${item(link.accessoryItemId)}`,
    ),
  ];
};
