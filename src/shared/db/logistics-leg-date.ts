import type { Expr } from "#db/select/expression.ts";
import { type SqlStatement, sql } from "#db/sql.ts";

/** Which leg of a delivery a run-sheet entry represents. */
export type DeliveryLegKind = "start" | "end";

/** SQL expression for a leg's calendar day (`start_at` or `end_at - 1 day`). */
export const legDateSql = (
  column: Expr<string | null> | SqlStatement,
  kind: DeliveryLegKind,
): SqlStatement =>
  kind === "start" ? sql`DATE(${column})` : sql`DATE(${column}, '-1 day')`;
