// effects: pure

import { sumByKey } from "#fp";
import type {
  AllocationCreateStatus,
  StockAllocationStatus,
} from "#shared/stock/machines.ts";

type Assignment = { readonly status: StockAllocationStatus };

export type StockCommandReceipt =
  | {
      readonly kind: "assign" | "transfer_hold";
      readonly result: {
        readonly replayed: boolean;
        readonly allocation: Assignment & {
          readonly initialStatus: AllocationCreateStatus;
        };
        readonly accessoryAllocations: readonly Assignment[];
      };
    }
  | {
      readonly kind: "approve";
      readonly result: {
        readonly replayed: boolean;
        readonly allocations: readonly Assignment[];
      };
    };

type AssignmentAction = AllocationCreateStatus | "transferred";

type StockCommandOutcome =
  | {
      readonly kind: "committed";
      readonly action: AssignmentAction | "approved";
    }
  | {
      readonly kind: "replayed";
      readonly action: AssignmentAction;
      readonly status: StockAllocationStatus;
      readonly accessories: ReadonlyMap<StockAllocationStatus, number>;
    }
  | {
      readonly kind: "replayed_plan";
      readonly assignments: ReadonlyMap<StockAllocationStatus, number>;
    };

const assignmentsByStatus = sumByKey(
  (row: Assignment) => row.status,
  () => 1,
);

/** A retry keeps the original action but reports the current status. */
export const stockCommandOutcome = (
  receipt: StockCommandReceipt,
): StockCommandOutcome => {
  if (receipt.kind === "approve") {
    return receipt.result.replayed
      ? {
          assignments: assignmentsByStatus(receipt.result.allocations),
          kind: "replayed_plan",
        }
      : { action: "approved", kind: "committed" };
  }
  const { allocation, accessoryAllocations, replayed } = receipt.result;
  const action =
    receipt.kind === "transfer_hold" ? "transferred" : allocation.initialStatus;
  return replayed
    ? {
        accessories: assignmentsByStatus(accessoryAllocations),
        action,
        kind: "replayed",
        status: allocation.status,
      }
    : { action, kind: "committed" };
};
