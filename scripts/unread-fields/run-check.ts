import { type CheckOutput, reportCheck } from "#scripts/check-report.ts";
import {
  formatUnreadFieldProblem,
  reconcileUnreadFields,
} from "#scripts/unread-fields/reconcile.ts";
import type { ScanReport } from "#scripts/unread-fields/scan.ts";

export interface UnreadFieldsCheckDeps {
  scan: (root: string) => Promise<ScanReport>;
}

/** Run the scan and compare every reportable field with its inline policy. */
export const runUnreadFieldsCheck = async (
  root: string,
  output: CheckOutput,
  deps: UnreadFieldsCheckDeps,
): Promise<number> => {
  const found = reconcileUnreadFields(await deps.scan(root)).map(
    formatUnreadFieldProblem,
  );
  return reportCheck({
    ...output,
    found,
    guide: "scripts/unread-fields/README.md",
    noun: "unread-field",
    success: "Every reported unread field sits under a current exemption rule.",
  });
};
