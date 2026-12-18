// effects: pure
/** The stock allocation machine on `/admin/schema`. The nodes, events, and
 *  moves live in `#shared/stock/machines.ts`. */

import type { AtlasMachine } from "#shared/schema-atlas/types.ts";
import { STOCK_ALLOCATION_MACHINE } from "#shared/stock/machines.ts";

/* jscpd:ignore-start -- static data, not code */
/** An allocation starts at `reserved` (or directly `checked_out`) and ends in
 *  one of the three terminal states: `returned`, `lost`, or `cancelled`. */
export const stockAllocationAtlas: AtlasMachine =
  STOCK_ALLOCATION_MACHINE.atlas({
    facts: ["active", "deletable"],
    layouts: {
      cancelled: { x: 420, y: 300 },
      checked_out: { x: 420, y: 120 },
      lost: { x: 700, y: 200 },
      reserved: { x: 140, y: 200 },
      returned: { x: 700, y: 60 },
    },
  });
/* jscpd:ignore-end */
