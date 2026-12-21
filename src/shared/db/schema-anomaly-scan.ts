/** Find stored rows that do not fit their declared machine rules. */

import * as v from "valibot";
import { combinePageParts, pageRows } from "#db/fill-together.ts";
import { type RowsStatement, sql, sqlList, typedSql } from "#db/sql.ts";
import { stockAnomaliesPart } from "#db/stock/anomaly-scan.ts";
import {
  RECOVERY_CHECKABLE_NODES,
  RECOVERY_STATE_WITHOUT_CHECKOUT_ID,
  recoveryCheckoutIdAgrees,
  SumupRecoveryStateSchema,
} from "#payment/sumup-recovery-machine-spec.ts";
import type {
  SchemaAnomaly,
  SchemaAnomalyKey,
  SchemaScanReport,
} from "#shared/schema-atlas/types.ts";

/** Enough rows to show the problem without an unbounded read — a healthy
 * site returns none at all. Shared by every bounded operator listing on the
 * system map. */
export const SCAN_LIMIT = 25;

interface SumupScanRow {
  readonly record_id: string;
  readonly recovery_state: string;
  readonly sumup_id: string;
}

const sumupAnomalyKey = (row: SumupScanRow): SchemaAnomalyKey => {
  if (!v.is(SumupRecoveryStateSchema, row.recovery_state)) {
    return "sumup_unknown_state";
  }
  return recoveryCheckoutIdAgrees({
    recoveryState: row.recovery_state,
    sumupId: row.sumup_id,
  })
    ? "sumup_check_time_mismatch"
    : "sumup_checkout_id_mismatch";
};

/** Which rule a returned SumUp row broke. The query only returns rows that
 * broke one, so a row whose word and checkout id agree is here for its
 * check time. */
const sumupAnomaly = (row: SumupScanRow): SchemaAnomaly => ({
  key: sumupAnomalyKey(row),
  recordId: row.record_id,
  state: row.recovery_state,
});

// The operator sees `reference_index`, a one-way code this database cannot
// turn back into the buyer's reference. `sumup_id` only picks which fault
// the row has, and no amount or buyer fact is selected. The word and
// checkout-id rule is `recoveryCheckoutIdAgrees`. The clock rule mirrors the
// declared checkable list bound below. A checkable row carries a well-formed
// check time. Every other row carries none.
const SUMUP_SCAN = sql`SELECT reference_index AS record_id, recovery_state, sumup_id
          FROM sumup_checkouts
         WHERE recovery_state NOT IN (${sqlList(SumupRecoveryStateSchema.options)})
            OR (recovery_state = ${RECOVERY_STATE_WITHOUT_CHECKOUT_ID}) != (sumup_id = '')
            OR CASE WHEN recovery_state IN (${sqlList(RECOVERY_CHECKABLE_NODES)})
                 THEN next_check_at IS NULL OR
                      strftime(
                        '%Y-%m-%dT%H:%M:%fZ', next_check_at, '+0 seconds'
                      )
                        IS NOT next_check_at
                 ELSE next_check_at IS NOT NULL
               END
         LIMIT ${SCAN_LIMIT}`;

/** Scan the stored rows for every declared impossible state. */
export const schemaAnomaliesPart = () =>
  combinePageParts(
    {
      stock: stockAnomaliesPart(SCAN_LIMIT),
      sumup: pageRows(typedSql<RowsStatement<SumupScanRow>>(SUMUP_SCAN)),
    },
    ({ stock, sumup }): SchemaScanReport => ({
      anomalies: [...sumup.map(sumupAnomaly), ...stock.anomalies],
      incomplete: stock.incomplete,
    }),
  );
