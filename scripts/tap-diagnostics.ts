/** The TAP diagnostic block one failing test emits: pretty JSON or YAML,
 *  parsed into the message and location the compact summary shows. */
import { takeWhile } from "@std/collections/take-while";
import * as v from "valibot";
import { mapNotNullish } from "#fp";
import { parseJsonSchemaOrNull } from "#scripts/read-json.ts";
import { requireValue } from "#shared/required-value.ts";
import { NO_TAP_DIAGNOSTIC } from "./tap-summary.ts";

const nullishField = <
  TSchema extends v.BaseSchema<unknown, unknown, v.BaseIssue<unknown>>,
>(
  schema: TSchema,
) =>
  v.pipe(
    v.nullish(schema),
    v.transform((value) => value ?? undefined),
  );

const TapDiagnosticSchema = v.object({
  at: nullishField(
    v.object({
      column: nullishField(v.number()),
      file: nullishField(v.string()),
      line: nullishField(v.number()),
    }),
  ),
  message: nullishField(v.string()),
  severity: nullishField(v.string()),
});

export type TapDiagnostic = v.InferOutput<typeof TapDiagnosticSchema>;

const STEP_FAILURE_RE = /^\d+\s+test\s+steps?\s+failed\.$/;

const leadingWhitespaceLength = (line: string): number =>
  line.length - line.trimStart().length;

const stripCommonIndent = (lines: readonly string[]): string => {
  const indents = lines
    .filter((line) => line.trim().length > 0)
    .map(leadingWhitespaceLength);
  const indent = indents.length > 0 ? Math.min(...indents) : 0;
  return lines.map((line) => line.slice(indent)).join("\n");
};

const parseYamlScalar = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return parseJsonSchemaOrNull(v.string(), trimmed) ?? trimmed.slice(1, -1);
  }
  return trimmed;
};

/** Lines beneath a YAML header that stay inside its block, until a non-blank
 * line at or below `baseIndent` satisfies `endsBlock`. */
const indentedBlockAfter = (
  lines: readonly string[],
  startIndex: number,
  baseIndent: number,
  endsBlock: (trimmed: string) => boolean,
): string[] =>
  takeWhile(
    lines.slice(startIndex + 1),
    (line) =>
      !line.trim() ||
      leadingWhitespaceLength(line) > baseIndent ||
      !endsBlock(line.trim()),
  );

const readYamlBlockScalar = (
  lines: readonly string[],
  startIndex: number,
  baseIndent: number,
): string =>
  stripCommonIndent(
    indentedBlockAfter(lines, startIndex, baseIndent, (trimmed) =>
      /^\w[\w-]*:/.test(trimmed),
    ),
  ).trimEnd();

const parseYamlMessage = (lines: readonly string[]): string | undefined => {
  for (const [index, line] of lines.entries()) {
    const match = line.match(/^(\s*)message:\s*(.*)$/);
    if (!match) continue;
    const value = requireValue(match[2], "YAML message value").trim();
    const baseIndent = requireValue(match[1], "YAML message indent").length;
    return value.startsWith("|") || value.startsWith(">")
      ? readYamlBlockScalar(lines, index, baseIndent)
      : parseYamlScalar(value);
  }
  return;
};

const parseAtEntry = (line: string): [string, string] | undefined => {
  const match = line.match(/^\s*(file|line|column):\s*(.*)$/);
  if (!match) return;
  return [
    requireValue(match[1], "YAML at key"),
    parseYamlScalar(requireValue(match[2], "YAML at value")),
  ];
};

const parseYamlAt = (
  lines: readonly string[],
): TapDiagnostic["at"] | undefined => {
  const atIndex = lines.findIndex((line) => /^(\s*)at:\s*$/.test(line));
  if (atIndex === -1) return;

  const atIndent = leadingWhitespaceLength(
    requireValue(lines[atIndex], "YAML at header"),
  );
  const block = indentedBlockAfter(lines, atIndex, atIndent, () => true);
  const fields = new Map(mapNotNullish(parseAtEntry)(block));
  const column = fields.get("column");
  const file = fields.get("file");
  const line = fields.get("line");
  return {
    ...(column !== undefined ? { column: Number(column) } : {}),
    ...(file !== undefined ? { file } : {}),
    ...(line !== undefined ? { line: Number(line) } : {}),
  };
};

const parseYamlTapDiagnostic = (text: string): TapDiagnostic | undefined => {
  const lines = text.split(/\r?\n/);
  const message = parseYamlMessage(lines);
  const at = parseYamlAt(lines);
  const diagnostic: TapDiagnostic = {
    ...(message !== undefined ? { message } : {}),
    ...(at !== undefined ? { at } : {}),
  };

  return diagnostic.message || diagnostic.at ? diagnostic : undefined;
};

export const parseTapDiagnosticBlock = (
  lines: readonly string[],
): TapDiagnostic => {
  const text = stripCommonIndent(lines).trimEnd();
  const trimmed = text.trim();
  if (!trimmed) {
    return { message: NO_TAP_DIAGNOSTIC };
  }

  return (
    parseJsonSchemaOrNull(TapDiagnosticSchema, trimmed) ??
    parseYamlTapDiagnostic(text) ?? { message: text }
  );
};

export const isStepFailureDiagnostic = (diagnostic: TapDiagnostic): boolean =>
  STEP_FAILURE_RE.test((diagnostic.message ?? "").trim());
