import { type TxScope, withTransaction } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { capacitySnapshotOn } from "#db/stock/query.ts";
import { planClaims, recordChange } from "#db/stock/reservation-command.ts";
import { byId, requiredMapValue, sumQuantityBy, uniqueBy } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import type { HandoverCommand } from "#shared/stock/booking-availability.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import type { HandoverTarget } from "#shared/stock/reservation-wire.ts";
import { destinationLoads } from "#shared/stock/scanner.ts";
import { todayDateInTz } from "#shared/timezone.ts";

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

export const handOver = (
  attendeeId: number,
  bookingId: number,
  action: HandoverCommand["action"],
  targets: readonly HandoverTarget[],
) =>
  withTransaction(async (tx) => {
    const change = await planClaims(
      tx,
      attendeeId,
      bookingId,
      action,
      targets,
      (row) => ({
        itemRevision: row.stockItem.revision,
        itemStatus: row.stockItem.status,
        locationId: row.stockItem.locationId,
        quantity: row.quantity,
      }),
    );
    if (typeof change === "string") return change;
    const { claims, write } = change;
    if (claims.some((row) => row.itemRevision !== row.target.itemRevision))
      return "refused";
    const items = uniqueBy((claim: (typeof claims)[number]) => claim.id)(
      claims,
    );
    const counts = quantities(claims);
    const event = action === "check_out" ? "checked out for" : "returned from";
    const describe = (id: number) =>
      `${event} booking #${bookingId} × ${requiredMapValue(counts, id)}`;
    if (action === "check_out") {
      const saved = await recordChange(tx, items, write, describe, true);
      return { ...saved, past: false, warnings: [] };
    }
    const ids = items.map((item) => destination(item)[0]);
    const [rows] = await readBatchOn(tx, [
      from(tables.stock_locations)
        .where({ id: ids })
        .pick("id", "kind", "path", "status"),
    ]);
    const bins = byId(rows);
    const accepts = (claim: (typeof claims)[number]) => {
      const [id, path] = destination(claim);
      const bin = bins.get(id);
      if (!bin || bin.path !== path) return false;
      return claim.trackingMode === UNIT_TRACKING_MODE
        ? claim.itemStatus === "checked_out" &&
            bin.kind === "bin" &&
            bin.status === "active"
        : claim.locationId === id;
    };
    if (!claims.every(accepts)) return "refused";
    const moves = items.map((item) => ({
      ...item,
      move: { from: item.locationId, to: destination(item)[0] },
    }));
    const saved = await recordChange(tx, moves, write, describe, true);
    const { lastDay } = saved.root;
    return {
      ...saved,
      past: lastDay !== null && lastDay < todayDateInTz(settingsRead.timezone),
      warnings: await returnWarnings(tx, counts, ids),
    };
  });
