import { join, relative } from "node:path";
import * as v from "valibot";
import { mapSequential, range } from "#fp";
import type { CapturedOutput } from "#scripts/process.ts";
import {
  type SourceLocation,
  type TlaToken,
  tokenizeTla,
} from "#scripts/tla/lex.ts";
import { parseJsonResult } from "#shared/read-json.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

export type PreparedSource = {
  name: string;
  source: string;
  encoded: string;
  tokens: TlaToken[];
};
export type CloneFile = {
  name: string;
  start: number;
  end: number;
  startLoc: SourceLocation;
  endLoc: SourceLocation;
};
export type TranslatedClone = Record<string, unknown> & {
  firstFile: CloneFile;
  format: "tla";
  fragment: string;
  lines: number;
  secondFile: CloneFile;
};
export type TranslatedReport = Record<string, unknown> & {
  duplicates: TranslatedClone[];
};

const LocSchema = v.object({
  column: integerAtLeast(0),
  line: integerAtLeast(1),
});

const CloneRangeSchema = v.object({
  endLoc: LocSchema,
  startLoc: LocSchema,
});

const CloneFileInputSchema = v.object({
  endLoc: LocSchema,
  name: v.string(),
  startLoc: LocSchema,
});

const DuplicateInputSchema = v.looseObject({
  firstFile: CloneFileInputSchema,
  secondFile: CloneFileInputSchema,
});

const RawReportSchema = v.looseObject({
  duplicates: v.array(DuplicateInputSchema),
  statistics: v.looseObject({
    total: v.looseObject({
      sources: integerAtLeast(1),
      tokens: integerAtLeast(1),
    }),
  }),
});

const encodeToken = (token: TlaToken): string =>
  `t${token.kind}x${range(0, token.text.length)
    .map((index) => token.text.charCodeAt(index).toString(16).padStart(4, "0"))
    .join("")}`;

export const prepareSource = (name: string, source: string): PreparedSource => {
  const tokens = tokenizeTla(source, name);
  return { encoded: tokens.map(encodeToken).join("\n"), name, source, tokens };
};

export const prepareSourceFiles = async (
  files: readonly string[],
  preparedDirectory: string,
): Promise<Map<string, PreparedSource>> => {
  const entries = await mapSequential(
    async ([index, file]: readonly [number, string]): Promise<
      [string, PreparedSource]
    > => {
      const prepared = prepareSource(
        relative(Deno.cwd(), file),
        await Deno.readTextFile(file),
      );
      const path = join(preparedDirectory, `${index}.txt`);
      await Deno.writeTextFile(path, prepared.encoded);
      return [path, prepared];
    },
  )([...files.entries()]);
  return new Map(entries);
};

export const sourceRange = (
  prepared: PreparedSource,
  value: unknown,
): CloneFile => {
  const { endLoc, startLoc } = v.parse(CloneRangeSchema, value);
  const firstLine = startLoc.line;
  const lastLine = endLoc.line;
  const firstColumn = startLoc.column;
  const lastColumn = endLoc.column;
  const encodedLines = prepared.encoded.split("\n");
  const exclusiveNextLine = lastColumn === 0 && lastLine > firstLine;
  const finalLine = exclusiveNextLine ? lastLine - 1 : lastLine;
  const first = prepared.tokens[firstLine - 1];
  const last = prepared.tokens[finalLine - 1];
  const lastText = encodedLines[finalLine - 1];
  if (
    !first ||
    !last ||
    firstLine > finalLine ||
    firstColumn !== 0 ||
    !lastText ||
    lastColumn !== (exclusiveNextLine ? 0 : lastText.length)
  ) {
    throw new Error("jscpd clone range falls outside the prepared tokens");
  }
  return {
    end: last.end.line,
    endLoc: last.end,
    name: prepared.name,
    start: first.start.line,
    startLoc: first.start,
  };
};

export const translateReport = (
  value: unknown,
  sources: ReadonlyMap<string, PreparedSource>,
): TranslatedReport => {
  const report = v.parse(RawReportSchema, value);
  if (report.statistics.total.sources !== sources.size) {
    throw new Error("jscpd did not analyse every selected source.");
  }
  const sourceFor = (name: string): PreparedSource => {
    const prepared = sources.get(name);
    if (!prepared) throw new Error(`Unknown prepared source: ${name}`);
    return prepared;
  };
  const duplicates: TranslatedClone[] = report.duplicates.map((clone) => {
    const prepared = sourceFor(clone.firstFile.name);
    const firstFile = sourceRange(prepared, clone.firstFile);
    const secondFile = sourceRange(
      sourceFor(clone.secondFile.name),
      clone.secondFile,
    );
    return {
      ...clone,
      firstFile,
      format: "tla",
      fragment: prepared.source.slice(
        firstFile.startLoc.position,
        firstFile.endLoc.position,
      ),
      lines: firstFile.end - firstFile.start + 1,
      secondFile,
    };
  });
  return { ...report, duplicates };
};

export const jscpdFailureError = (result: CapturedOutput): Error =>
  new Error(`jscpd failed (${result.code}): ${result.stderr}${result.stdout}`);

/** Parse raw jscpd JSON output, preferring jscpd's own error on failed runs. */
export const parseJscpdReportJson = (
  rawReport: string | null,
  result: CapturedOutput,
): unknown => {
  const parsed = rawReport === null ? null : parseJsonResult(rawReport);
  if (parsed?.ok) return parsed.value;
  if (!result.success) throw jscpdFailureError(result);
  if (parsed === null) throw new Error("jscpd did not write jscpd-report.json");
  throw parsed.error;
};
