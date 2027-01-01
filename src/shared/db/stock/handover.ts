import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { liveTicketLine } from "#db/attendees/ticket-lines.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { legDateSql } from "#db/logistics-leg-date.ts";
import { readBatchOn } from "#db/read.ts";
import { and, equal, inQuery, valued } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { byId, requiredMapValue, sumQuantityBy, unique, uniqueBy } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import type { HandoverCommand } from "#shared/stock/booking-availability.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import type { HandoverTarget } from "#shared/stock/reservation-wire.ts";
import { destinationLoads } from "#shared/stock/scanner.ts";
import type { DateString } from "#shared/validation/date-string.ts";
import { warehouseReads } from "./holds.ts";
import { capacitySnapshotOn } from "./query.ts";
import {
  buildClaimUpdate,
  planClaims,
  readClaimFields,
  recordChange,
  targetIds,
} from "./reservation-command.ts";

const destination = ({ target }: { target: HandoverTarget }) =>
  requireValue(target.destination, "A return needs a destination");

/** Subtract only this return. The rest of the batch was already on the shelf. */
const returnWarnings = async (
  tx: TxScope,
  returned: Map<number, number>,
  bins: number[],
) => {
  const [locations, items, links] = await capacitySnapshotOn(tx);
  const before = items.flatMap((item) => {
    const count = returned.get(item.id);
    if (!count) return item;
    return item.quantity === count
      ? []
      : { ...item, quantity: item.quantity - count };
  });
  return destinationLoads(locations, links, { after: items, before }, bins)
    .filter((check) => check.worse)
    .map((check) => check.location.path);
};

const quantities = sumQuantityBy("id");

const handoverDetails = (
  row: Node<"stock_allocations", { stockItem: object }>,
) => ({
  itemRevision: row.stockItem.revision,
  itemStatus: row.stockItem.status,
  locationId: row.stockItem.locationId,
  quantity: row.quantity,
});

type HandoverClaimRow = {
  readonly id: number;
  readonly itemRevision: number;
  readonly itemStatus: DecodedRowOf<"stock_items">["status"];
  readonly locationId: number;
  readonly name: string;
  readonly quantity: number;
  readonly target: HandoverTarget;
  readonly trackingMode: DecodedRowOf<"stock_items">["trackingMode"];
};

type HandoverPlan = {
  claims: readonly HandoverClaimRow[];
  write: Parameters<typeof recordChange>[2];
};

const executeHandover = async (
  tx: TxScope,
  action: HandoverCommand["action"],
  change: HandoverPlan,
  labelBookings: (id: number) => string,
) => {
  const { claims, write } = change;
  if (claims.some((row) => row.itemRevision !== row.target.itemRevision))
    return "refused" as const;
  const items = uniqueBy((claim: HandoverClaimRow) => claim.id)(claims);
  const counts = quantities(claims);
  const verb = action === "check_out" ? "checked out for" : "returned from";
  const describe = (id: number) =>
    `${verb} booking ${labelBookings(id)} × ${requiredMapValue(counts, id)}`;
  if (action === "check_out") {
    const saved = await recordChange(tx, items, write, describe, true);
    return { ...saved, warnings: [] as string[] };
  }
  const ids = items.map((item) => destination(item)[0]);
  const [rows] = await readBatchOn(tx, [
    from(tables.stock_locations)
      .where({ id: ids })
      .pick("id", "kind", "path", "status"),
  ]);
  const bins = byId(rows);
  const accepts = (claim: HandoverClaimRow) => {
    const [id, path] = destination(claim);
    const bin = bins.get(id);
    if (!bin || bin.path !== path) return false;
    return claim.trackingMode === UNIT_TRACKING_MODE
      ? claim.itemStatus === "checked_out" &&
          bin.kind === "bin" &&
          bin.status === "active"
      : claim.locationId === id;
  };
  if (!claims.every(accepts)) return "refused" as const;
  const moves = items.map((item) => ({
    ...item,
    move: { from: item.locationId, to: destination(item)[0] },
  }));
  const saved = await recordChange(tx, moves, write, describe, true);
  return { ...saved, warnings: await returnWarnings(tx, counts, ids) };
};

export type DeliveryHandoverScope = {
  readonly date: DateString;
  readonly userId: number;
};

type HandoverParams = readonly [
  action: HandoverCommand["action"],
  targets: readonly HandoverTarget[],
];

export const handOver = (
  attendeeId: number,
  bookingId: number,
  ...[action, targets]: HandoverParams
) =>
  withTransaction(async (tx) => {
    const change = await planClaims(
      tx,
      attendeeId,
      bookingId,
      action,
      targets,
      handoverDetails,
    );
    return typeof change === "string"
      ? change
      : executeHandover(tx, action, change, () => `#${bookingId}`);
  });

const runDeliveryHandover = async (
  tx: TxScope,
  scope: DeliveryHandoverScope,
  action: HandoverCommand["action"],
  targets: readonly HandoverTarget[],
) => {
  const ids = targetIds(targets);
  const userAgentIds = from(tables.user_logistics_agents)
    .where({ userId: scope.userId })
    .values((row) => row.agentId);
  const kind = action === "check_out" ? "start" : "end";
  const ownedBase = () =>
    from(tables.stock_allocations, {
      listingAttendee: { attendee: {} },
      stockItem: {},
    })
      .where({ id: ids })
      .where(({ listingAttendee: line }) =>
        and(
          liveTicketLine(line),
          equal(line.attendee.kind, ATTENDEE_KIND),
          inQuery(
            kind === "start" ? line.startAgentId : line.endAgentId,
            userAgentIds,
          ),
          equal(
            valued<string | null>(
              legDateSql(kind === "start" ? line.startAt : line.endAt, kind),
            ),
            scope.date,
          ),
        ),
      );
  const spec = readClaimFields(action, ids, (claim) => ({
    ...handoverDetails(claim),
    bookingId: claim.listingAttendeeId,
  }));
  const result = await warehouseReads(tx, [
    ownedBase().pick("id"),
    ownedBase().where(spec.where).select(spec.select),
  ]);
  if (!result.ok) return result.error;
  if (result.value[0].length !== unique(ids).length)
    return "not_yours" as const;
  const change = buildClaimUpdate(result.value[1], action, targets);
  if (typeof change === "string") return change;
  const bookingsByItem = Map.groupBy(result.value[1], (row) => row.id);
  return executeHandover(tx, action, change, (id) =>
    unique(
      requiredMapValue(bookingsByItem, id).map((row) => `#${row.bookingId}`),
    ).join(", "),
  );
};

/** Hand over allocations only when the user drives the matching leg on `date`. */
export const deliveryHandOver = (
  scope: DeliveryHandoverScope,
  ...[action, targets]: HandoverParams
) => withTransaction((tx) => runDeliveryHandover(tx, scope, action, targets));
