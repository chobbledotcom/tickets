// effects: pure
/** The stock item machine on `/admin/schema`. The nodes, the events and the
 *  moves live in `#shared/stock/machines.ts`. This module adds the layout
 *  and the fact that an operator reads at a glance. */

import type { AtlasMachine } from "#shared/schema-atlas/types.ts";
import { STOCK_ITEM_MACHINE } from "#shared/stock/machines.ts";

/* jscpd:ignore-start -- static data, not code */
/** An item starts on the left and leaves on the right. The states in which
 *  it is away sit in the second column, and the states in which it cannot
 *  be used sit in the third. */
export const stockItemAtlas: AtlasMachine = STOCK_ITEM_MACHINE.atlas({
  facts: { deletable: (node) => node.deletable },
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
  start: "available",
});
/* jscpd:ignore-end */
