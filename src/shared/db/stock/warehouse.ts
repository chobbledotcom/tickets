import {
  enabledFeaturesSettingQuery,
  isWarehouseEnabledFromRows,
} from "#db/admin-features.ts";
import type { TxScope } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import type { SqlStatement } from "#db/sql.ts";
import { errorResult, okResult } from "#shared/result.ts";

/** Check the Warehouse switch in the same transaction as the command's reads. */
export const readWarehouseBatchOn = async <
  const Reads extends readonly SqlStatement[],
>(
  tx: TxScope,
  reads: Reads,
) => {
  const [features, ...rows] = await readBatchOn(tx, [
    enabledFeaturesSettingQuery(),
    ...reads,
  ]);
  return isWarehouseEnabledFromRows(features)
    ? okResult(rows)
    : errorResult({ code: "warehouse_disabled" } as const);
};
