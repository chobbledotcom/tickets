// effects: pure
/** The stock item machine on `/admin/schema`. The nodes, the events and the
 *  moves live in `#shared/stock/machines.ts`. This module adds the layout
 *  and the fact that an operator reads at a glance. */

import type { AtlasMachine } from "#shared/schema-atlas/types.ts";
import { allowedItemEventsWithAllocations } from "#shared/stock/items.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";

/* jscpd:ignore-start -- static data, not code */
/** An item starts on the left and leaves on the right. The states in which
 *  it is away sit in the second column, and the states in which it cannot
 *  be used sit in the third. */
const machineAtlas = STOCK_ITEM_MACHINE.atlas({
  facts: ["movable", "outOfUse", "deletable"],
  layouts: {
    available: { x: 140, y: 280 },
    checked_out: { x: 420, y: 220 },
    damaged: { x: 700, y: 280 },
    in_transit: { x: 420, y: 400 },
    maintenance: { x: 700, y: 100 },
    missing: { x: 700, y: 460 },
    reserved: { x: 420, y: 60 },
    retired: { x: 980, y: 280 },
  },
});

/** The Reserved node shows the actions of an available item on hold. */
export const stockItemAtlas: AtlasMachine = {
  ...machineAtlas,
  states: machineAtlas.states.map((state) =>
    state.id === "reserved"
      ? {
          ...state,
          edges: allowedItemEventsWithAllocations("available", "reserved").map(
            (event) => ({
              actor: "owner" as const,
              labelKey: `schema.stock_items.edge.${event}`,
              to: STOCK_ITEM_MACHINE.moveOrRefusal("available", event),
            }),
          ),
        }
      : state,
  ),
};
/* jscpd:ignore-end */
