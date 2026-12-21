import { readBatchPrimary } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { liveHoldsQuery } from "#db/stock/hold-reads.ts";
import { createStockHold, releaseStockHold } from "#db/stock/holds.ts";
import { stockItemWrites } from "#db/stock/items.ts";
import { sumOf } from "#fp";
import {
  itemForm,
  observedSteps,
  openStockSite,
  withStockDb,
  writeOutcome,
} from "#scripts/verify-models/stock-fixtures.ts";
import { addDays } from "#shared/dates.ts";
import { requireValue } from "#shared/required-value.ts";
import { requireSuccess } from "#shared/result.ts";
import {
  freeStockQuantity,
  holdRefusal,
  holdState,
  type StockHold,
} from "#shared/stock/holds.ts";
import { DAY_MS } from "#shared/time-constants.ts";
import { todayDateInTz } from "#shared/timezone.ts";

type Command =
  | readonly ["claim", string, number, string]
  | readonly ["release" | "staleRelease" | "nextDay", string];

const today = () => todayDateInTz(settingsRead.timezone);
const heldUnits = sumOf((hold: StockHold) => hold.quantity);

const stored = async (id: number) => {
  const [[row], holds] = await readBatchPrimary([
    from(tables.stock_items)
      .where({ id })
      .pick("quantity", "revision", "status"),
    liveHoldsQuery(today(), [id]),
  ]);
  const item = requireValue(row, `Missing stock item ${id}`);
  return {
    holds,
    state: {
      ...item,
      free: freeStockQuantity(item, heldUnits(holds)),
      live: holds
        .toSorted((a, b) => a.id - b.id)
        .map(({ heldFor, quantity, revision }) => ({
          heldFor,
          quantity,
          revision,
        })),
    },
  };
};

const claim = async (
  stockItemId: number,
  revision: number,
  heldFor: string,
  quantity: number,
  idempotencyKey: string,
) => {
  const result = await createStockHold({
    heldFor,
    idempotencyKey,
    lastDay: addDays(today(), 1),
    quantity,
    revision,
    stockItemId,
  });
  if (!result.ok) return holdRefusal(result.error).code;
  return result.value.replayed ? "replayed" : "written";
};

export const observeSupply =
  (quantity: number) => (commands: readonly Command[]) =>
    withStockDb(async (clock) => {
      const site = await openStockSite();
      const { id } = requireSuccess(
        await stockItemWrites.create({
          ...itemForm("Cable", site.id, null),
          quantity,
          trackingMode: quantity === 1 ? "unit" : "bulk",
        }),
      );
      return observedSteps(
        () => stored(id),
        async ([action, name, requested, key]: Command, before) => {
          if (action === "claim") {
            return claim(id, before.state.revision, name, requested, key);
          }
          const hold = requireValue(
            before.holds.find((row) => row.heldFor === name),
            `Missing hold for ${name}`,
          );
          if (action === "nextDay") {
            clock.tick(DAY_MS);
            return holdState(hold, today());
          }
          return writeOutcome(
            await releaseStockHold({
              holdId: hold.id,
              revision: hold.revision + Number(action === "staleRelease"),
              stockItemId: id,
            }),
          );
        },
      )(commands);
    });
