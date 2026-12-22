// effects: pure
import type { AtlasMachine } from "#shared/schema-atlas/types.ts";
import { STOCK_ALLOCATION_MACHINE } from "#shared/stock/machines.ts";

export const stockAllocationAtlas: AtlasMachine =
  STOCK_ALLOCATION_MACHINE.atlas({
    facts: ["deletable"],
    layouts: {
      cancelled: { x: 420, y: 240 },
      checked_out: { x: 420, y: 80 },
      reserved: { x: 140, y: 160 },
      returned: { x: 700, y: 80 },
    },
  });
