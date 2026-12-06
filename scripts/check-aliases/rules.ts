import { resolveExports } from "#scripts/check-aliases/bindings.ts";
import { findSyntaxAliases } from "#scripts/check-aliases/syntax.ts";
import { byLine } from "#scripts/check-report.ts";
import type { PerFileFinding } from "#scripts/check-runner.ts";
import { lineColumnAt } from "#scripts/line-column.ts";
import { parseProgram } from "#scripts/parse-program.ts";

export interface AliasIssue extends PerFileFinding {
  alias: string;
  target: string;
}

/** Compiler fixtures that test how unread-fields tracks type and export aliases. */
const UNREAD_FIELDS_FIXTURE = /(^|\/)test\/scripts\/unread-fields\/fixture\//;

/** Report symbol aliases across imports, exports, plain types, and top-level constants. */
export const findIssues = (file: string, content: string): AliasIssue[] => {
  if (UNREAD_FIELDS_FIXTURE.test(file)) return [];
  const program = parseProgram(file, content);
  const resolved = resolveExports(program, content);
  const reported = new Set(
    resolved.map((entry) => `${entry.start}:${entry.exported}`),
  );
  const exportIssues: AliasIssue[] = resolved.map((entry) => ({
    alias: entry.exported,
    fix: entry.foreign
      ? `let callers import ${entry.target} from its own module, and drop the second name`
      : `export ${entry.target} itself, and let callers use it`,
    line: lineColumnAt(content, entry.start).line,
    problem: `"${entry.exported}" renames the imported ${entry.target}`,
    rule: "alias-export",
    target: entry.target,
  }));
  const syntaxIssues: AliasIssue[] = findSyntaxAliases(file, program, content)
    .filter((entry) => !reported.has(`${entry.start}:${entry.alias}`))
    .map((entry) => ({
      alias: entry.alias,
      fix: entry.fix,
      line: lineColumnAt(content, entry.start).line,
      problem: entry.problem,
      rule: entry.rule,
      target: entry.target,
    }));
  return [...exportIssues, ...syntaxIssues].toSorted(byLine);
};
