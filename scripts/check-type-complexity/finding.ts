/** A stable key separates two contracts that trigger the same rule. */
export interface Finding {
  key: string;
  message: string;
  rule: string;
  severity: "error" | "warning";
  start: number;
}
