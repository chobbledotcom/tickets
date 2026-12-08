// effects: pure
/** The stock location machine on `/admin/schema`. The nodes, the events and
 *  the moves live in `#shared/stock/machines.ts`. This module adds the
 *  layout and the facts that an operator reads at a glance. */

import type { AtlasMachine } from "#shared/schema-atlas/types.ts";
import { STOCK_LOCATION_MACHINE } from "#shared/stock/machines.ts";

/* jscpd:ignore-start -- static data, not code */
/** A location starts on the left and leaves on the right. The three states
 *  that hold it back sit between. */
export const stockLocationAtlas: AtlasMachine = STOCK_LOCATION_MACHINE.atlas({
  facts: {
    accepts_putaway: (node) => node.acceptsPutaway,
    deletable: (node) => node.deletable,
  },
  layouts: {
    active: { x: 140, y: 240 },
    full: { x: 420, y: 80 },
    maintenance: { x: 420, y: 400 },
    quarantine: { x: 420, y: 240 },
    retired: { x: 700, y: 240 },
  },
  start: "active",
});
/* jscpd:ignore-end */
