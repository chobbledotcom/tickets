import { type TxScope, withTransaction } from "#db/client.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { movementWrite } from "#db/stock/movement-writes.ts";
import { capacitySnapshotOn } from "#db/stock/query.ts";
import { planClaim } from "#db/stock/reservation-command.ts";
import { firstRowOn } from "#db/stock/revision-writes.ts";
import { update } from "#db/write.ts";
import { logNameActivity } from "#shared/rest/record.ts";
import type { HandoverCommand } from "#shared/stock/booking-availability.ts";
import { savedMovementOrNull, statusChangeOf } from "#shared/stock/items.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";
import { STOCK_ITEM_ACTIVITY_NAME } from "#shared/stock/primitives.ts";
import { destinationLoads } from "#shared/stock/scanner.ts";
import { todayDateInTz } from "#shared/timezone.ts";

const checkedBin = async (
  tx: TxScope,
  [id, path]: Extract<HandoverCommand, { action: "return" }>["destination"],
) => {
  const bin = await firstRowOn(
    tx,
    from(tables.stock_locations)
      .where({ id, kind: "bin", status: "active" })
      .pick("path"),
  );
  return bin?.path === path;
};

/** The saved unit now counts towards each limit. Omit it for the previous load. */
const returnWarnings = async (tx: TxScope, unitId: number, binId: number) => {
  const [locations, items, links] = await capacitySnapshotOn(tx);
  const before = items.filter((item) => item.id !== unitId);
  return destinationLoads(locations, links, { after: items, before }, binId)
    .filter((check) => check.worse)
    .map((check) => check.location.path);
};

const logItem = logNameActivity(STOCK_ITEM_ACTIVITY_NAME);

const changesFor = async (
  tx: TxScope,
  attendeeId: number,
  command: HandoverCommand,
) => {
  const outgoing = command.action === "check_out";
  const plan = await planClaim(tx, attendeeId, command, (row) => ({
    itemRevision: row.stockItem.revision,
    itemStatus: row.stockItem.status,
    lastDay: row.lastDay,
    locationId: row.stockItem.locationId,
  }));
  if (typeof plan === "string") return plan;
  const { claim } = plan;
  const item = STOCK_ITEM_MACHINE.plan(
    { revision: claim.itemRevision, status: claim.itemStatus },
    {
      event: outgoing ? "check_out" : "check_in",
      revision: command.itemRevision,
    },
  );
  if (!item.ok) return "refused" as const;
  if (!outgoing && !(await checkedBin(tx, command.destination)))
    return "refused" as const;
  return { ...plan, item: item.value };
};

export const handOver = (attendeeId: number, command: HandoverCommand) =>
  withTransaction(async (tx) => {
    const change = await changesFor(tx, attendeeId, command);
    if (typeof change === "string") return change;
    const { claim, write, item } = change;
    const { bookingId } = command;
    const outgoing = command.action === "check_out";

    const { id, name, lastDay } = claim;
    const locationId = outgoing ? claim.locationId : command.destination[0];
    const saved = { ...item, locationId };
    const moved = savedMovementOrNull(
      { locationId: claim.locationId, status: saved.status },
      saved,
    );
    const target = { id, status: saved.status };
    await tx.batch([
      write,
      update(tables.stock_items, saved).where({
        id,
        revision: command.itemRevision,
      }),
      movementWrite(target, statusChangeOf({ status: claim.itemStatus })),
      ...(moved ? [movementWrite(target, moved)] : []),
    ]);
    if (outgoing) {
      await logItem(name, `checked out for booking #${bookingId}`, tx);
      return { bin: null, name, past: false, warnings: [] };
    }
    await logItem(name, `returned from booking #${bookingId}`, tx);
    return {
      bin: command.destination[1],
      name,
      past: lastDay !== null && lastDay < todayDateInTz(settingsRead.timezone),
      warnings: await returnWarnings(tx, id, locationId),
    };
  });
