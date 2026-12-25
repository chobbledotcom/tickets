// effects: pure
import type { AtlasMachine } from "#shared/schema-atlas/types.ts";
import { STOCK_ALLOCATION_MACHINE } from "#shared/stock/machines.ts";

export const stockAllocationAtlas: AtlasMachine =
  STOCK_ALLOCATION_MACHINE.atlas({
    facts: ["deletable"],
    /* jscpd:ignore-start -- static data, not code */
    layouts: {
      cancelled: { x: 420, y: 240 },
      checked_out: { x: 420, y: 80 },
      lost: { x: 700, y: 240 },
      reserved: { x: 140, y: 160 },
      returned: { x: 700, y: 80 },
    },
    /* jscpd:ignore-end */
  });
