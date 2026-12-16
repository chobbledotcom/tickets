import { t } from "#i18n";
import { infoRedirect, redirect } from "#routes/response.ts";
import {
  type StockCommandReceipt,
  stockCommandOutcome,
} from "#shared/stock/allocations/outcome.ts";
import type { StockAllocationStatus } from "#shared/stock/machines.ts";
import { allocationStatusWord } from "#templates/admin/stock/allocation-actions.tsx";

const successKeys = {
  approved: "stock.plan.success.approved",
  checked_out: "stock.allocation.success.checked_out",
  reserved: "stock.allocation.success.reserved",
  transferred: "stock.allocation.success.transferred",
} as const;

const replayKeys = {
  checked_out: "stock.allocation.replay.checked_out",
  reserved: "stock.allocation.replay.reserved",
  transferred: "stock.allocation.replay.transferred",
} as const;

const assignmentCounts = (counts: ReadonlyMap<StockAllocationStatus, number>) =>
  Array.from(counts, ([status, count]) =>
    t("stock.allocation.replay.count", {
      count,
      status: allocationStatusWord(status),
    }),
  ).join(", ");

export const stockCommandRedirect = (
  returnTo: string,
  receipt: StockCommandReceipt,
): Response => {
  const outcome = stockCommandOutcome(receipt);
  if (outcome.kind === "committed") {
    return redirect(returnTo, t(successKeys[outcome.action]), true);
  }
  if (outcome.kind === "replayed_plan") {
    return infoRedirect(
      returnTo,
      t("stock.plan.replay", {
        counts: assignmentCounts(outcome.assignments),
      }),
    );
  }
  const message = t(replayKeys[outcome.action], {
    status: allocationStatusWord(outcome.status),
  });
  if (outcome.accessories.size === 0) return infoRedirect(returnTo, message);
  const accessories = t("stock.allocation.replay.accessories", {
    counts: assignmentCounts(outcome.accessories),
  });
  return infoRedirect(returnTo, `${message} ${accessories}`);
};
