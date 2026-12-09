/**
 * No raw `try { JSON.parse(...) } catch` outside `#shared/read-json.ts`.
 *
 * Boundary JSON parsing belongs in one shared helper (`readJson`,
 * `parseJsonOrNull`, or `parseJsonWith` from `#shared/read-json.ts`) so
 * every caller keeps `try/catch` narrow and shares one failure shape.
 */

import {
  isNestedFunction,
  isStaticMemberCall,
  positionsRule,
} from "#scripts/node-rule.ts";
import { parseProgram } from "#scripts/parse-program.ts";
import { nodesOf } from "#scripts/walk-nodes.ts";

const isJsonParseCall = isStaticMemberCall("JSON", "parse");

const collectRawJsonStarts = (file: string, content: string): number[] =>
  file.endsWith("shared/read-json.ts")
    ? []
    : [
        ...new Set<number>(
          [...nodesOf(parseProgram(file, content))]
            .filter((node) => node.type === "TryStatement")
            .flatMap((tryNode) =>
              [...nodesOf(tryNode.block, isNestedFunction)]
                .filter(isJsonParseCall)
                .map((call) => call.start as number),
            ),
        ),
      ];

/** Every `JSON.parse` wrapped in `try/catch` in one file, in line order. */
export const findIssues = positionsRule(collectRawJsonStarts, {
  fix: "use readJson, parseJsonOrNull, or parseJsonWith from #shared/read-json.ts",
  problem:
    "`JSON.parse` inside `try/catch` duplicates the shared JSON boundary helper",
  rule: "raw-json-parse",
});
