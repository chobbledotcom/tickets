import { parseProgram } from "#scripts/parse-program.ts";
import { nodesOf } from "#scripts/walk-nodes.ts";

/** Count the syntax nodes the JavaScript parser builds for a bundle. */
export const countJavaScriptAstNodes = (source: string): number =>
  nodesOf(parseProgram("bundle.js", source)).filter((node) => "type" in node)
    .length;
