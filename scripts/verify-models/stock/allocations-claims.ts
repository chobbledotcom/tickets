import { assert } from "@std/assert";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { loadStockAllocationLossImpact } from "#db/stock/allocations/reads.ts";
import { transitionStockAllocations } from "#db/stock/allocations/transitions.ts";
import { createStockHold, releaseStockHold } from "#db/stock/holds.ts";
import { lazyRef, sumOf } from "#fp";
import { keyedWriteOutcome } from "#scripts/verify-models/stock/fixtures.ts";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { holdRefusal, type StockHold } from "#shared/stock/holds.ts";
import { JUNE_FRI, JUNE_SAT, JUNE_SUN } from "#test-utils/stock-fixtures.ts";

const lastDays = {
  holdFriday: JUNE_FRI.startDay,
  holdSunday: JUNE_SUN.startDay,
  holdUnit: JUNE_SAT.startDay,
  holdWeekend: JUNE_SUN.startDay,
};

export type HoldAction = keyof typeof lastDays;

export const holdHistory = () =>
  from(tables.stock_holds).pick(
    "id",
    "revision",
    "stockItemId",
    "quantity",
    "idempotencyKey",
    "outcome",
    "allocationId",
  );

type StoredHold = Pick<
  StockHold,
  "id" | "revision" | "stockItemId" | "quantity" | "outcome" | "allocationId"
> & {
  readonly idempotencyKey: string;
};

/** The two batch holds start on Friday. The one-day hold stays in
 * history after the live query stops reporting its quantity. */
export const holdEvidence = (
  rows: readonly StoredHold[],
  live: readonly Pick<StockHold, "id" | "quantity">[],
  unitAllocation: number | undefined,
  bulkAllocation: number | undefined,
) => {
  const find = (key: HoldAction) =>
    rows.find((row) => row.idempotencyKey === key);
  const state = (key: HoldAction) => {
    const row = find(key);
    if (!row) return "none";
    if (row.outcome !== "open") return row.outcome;
    const active = live.some((hold) => hold.id === row.id);
    return active ? "open" : "expired";
  };
  return {
    evidence: {
      FridayHold: state("holdFriday"),
      Held: sumOf((row: Pick<StockHold, "quantity">) => row.quantity)(live),
      HoldLinks: rows.every(
        (row) =>
          row.quantity === 1 &&
          (row.outcome !== "transferred" ||
            row.allocationId ===
              (row.idempotencyKey === "holdUnit"
                ? unitAllocation
                : bulkAllocation)),
      ),
      SundayHold: state("holdSunday"),
      UnitHold: state("holdUnit"),
      WeekendHold: state("holdWeekend"),
    },
    hold: (key: HoldAction) => requireValue(find(key), `Missing hold ${key}`),
  };
};

export const placeHold = async (
  action: HoldAction,
  stockItemId: number,
  revision: number,
) => {
  const result = await createStockHold({
    heldFor: action === "holdWeekend" ? "Alice" : "Bob",
    idempotencyKey: action,
    lastDay: lastDays[action],
    quantity: 1,
    revision,
    stockItemId,
  });
  return result.ok
    ? keyedWriteOutcome(okResult(result.value))
    : errorResult(holdRefusal(result.error).code);
};

export const commandResult = <
  Value,
  Failure extends string | { readonly code: string },
>(
  result: Result<Value, Failure>,
): Result<Value, string> =>
  result.ok
    ? okResult(result.value)
    : errorResult(
        typeof result.error === "string" ? result.error : result.error.code,
      );

export const releaseHold = async ({ id, revision, stockItemId }: StoredHold) =>
  commandResult(await releaseStockHold({ holdId: id, revision, stockItemId }));

const reviewLoss = async (id: number) => {
  const preview = await loadStockAllocationLossImpact(id);
  assert(preview?.kind === "ready", "No checked-out claim for the loss review");
  return {
    affected: `${preview.allocation.trackingMode}:${preview.impact.affectedOrders.length}`,
    expectedPreviewToken: preview.previewToken,
    target: { id, revision: preview.allocation.revision },
  };
};

/** Keep the operator's actual review across other commands. A control
 * substitutes a fresh token without a new review to expose a second effect. */
export const lossReview = () => {
  const [read, save] = lazyRef<{
    readonly affected: string;
    readonly expectedPreviewToken: string;
    readonly target: { readonly id: number; readonly revision: number };
  } | null>(() => null);
  return {
    affected: () => read()?.affected ?? "none",
    preview: async (id: number) => {
      save(await reviewLoss(id));
      return okResult(undefined);
    },
    report: async (mode: "reviewed" | "wrong" | "bypass") => {
      const { target, expectedPreviewToken } = requireValue(
        read(),
        "Missing loss review",
      );
      const token =
        mode === "bypass"
          ? (await reviewLoss(target.id)).expectedPreviewToken
          : mode === "wrong"
            ? "other-review"
            : expectedPreviewToken;
      return commandResult(
        await transitionStockAllocations({
          event: "mark_lost",
          expectedPreviewToken: token,
          targets: [target],
        }),
      );
    },
    returned: () => requireValue(read(), "Missing lost claim").target,
  };
};
