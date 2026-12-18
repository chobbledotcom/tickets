import type { RecordedMoveReceipt } from "#shared/stock/move-receipt.ts";
import {
  CAP,
  ITEM_INSPECT,
  LOC_INSPECT,
  SCAN_EXTRA,
  SCAN_SPK,
} from "#test/ui/client/stock-scanner-fixtures.ts";

export const RECORDED_MOVE_RESPONSE = (
  opts: Partial<Omit<RecordedMoveReceipt, "kind" | "version">> & {
    currentLocationId?: number;
    currentLocationPath?: string;
    replayed?: boolean;
  } = {},
) => {
  const destId = opts.destinationId ?? 2;
  const destPath = opts.destinationPath ?? "B2";
  const moved = opts.movedAccessories ?? [];
  const partial = opts.partialMoves ?? [];
  const skipped = opts.skippedAccessories ?? [];
  const sku = opts.sku ?? "SPK-1";
  return {
    current_location_path: opts.currentLocationPath ?? destPath,
    item: {
      ...ITEM_INSPECT().item,
      location_id: opts.currentLocationId ?? destId,
      revision: 3,
      sku,
    },
    location_capacity: CAP(true, 1000),
    moved_accessories: moved,
    ...(partial.length > 0 ? { partial_moves: partial } : {}),
    receipt: {
      destination_id: destId,
      destination_path: destPath,
      kind: "recorded" as const,
      moved_accessories: moved,
      partial_moves: partial,
      skipped_accessories: skipped,
      sku,
      version: 1 as const,
    },
    replayed: opts.replayed ?? false,
    skipped_accessories: skipped,
  };
};

export const baseScannerRoutes = (
  extraInspect: ReturnType<typeof ITEM_INSPECT>,
  itemInspect: ReturnType<typeof ITEM_INSPECT> = ITEM_INSPECT(),
): [string, () => Response][] => [
  ["/warehouse/scan?q=SPK-1", () => Response.json(SCAN_SPK)],
  ["/warehouse/scan?q=EXTRA-1", () => Response.json(SCAN_EXTRA)],
  [
    "/warehouse/inspect?kind=stock_location&id=2",
    () => Response.json(LOC_INSPECT()),
  ],
  [
    "/warehouse/inspect?kind=stock_item&id=10",
    () => Response.json(itemInspect),
  ],
  [
    "/warehouse/inspect?kind=stock_item&id=99",
    () => Response.json(extraInspect),
  ],
];
