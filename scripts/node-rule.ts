/**
 * Shared builder for per-file AST checks that report every matching node with
 * one fixed finding message. Keeps every AST rule in `scripts/check-*` flat
 * and free of duplicated walk/sort boilerplate.
 */

import { byLine } from "#scripts/check-report.ts";
import type { PerFileFinding } from "#scripts/check-runner.ts";
import { lineColumnAt } from "#scripts/line-column.ts";
import { parseProgram } from "#scripts/parse-program.ts";
import { nodesOf, type ProgramNode } from "#scripts/walk-nodes.ts";

/** Build a per-file AST rule from a node predicate and its finding copy. */
export const nodeRule =
  (
    matches: (node: ProgramNode) => boolean,
    copy: Omit<PerFileFinding, "line">,
  ) =>
  (file: string, content: string): PerFileFinding[] =>
    [...nodesOf(parseProgram(file, content))]
      .filter(matches)
      .map((node) => ({
        ...copy,
        line: lineColumnAt(content, node.start as number).line,
      }))
      .toSorted(byLine);
