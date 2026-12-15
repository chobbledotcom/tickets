import * as v from "valibot";
import { mapSequential, partition, unique } from "#fp";
import type { Alias } from "#scripts/check-imports/rules.ts";
import { AliasesSchema } from "#scripts/check-imports/run.ts";
import {
  type CheckOutput,
  escapeAnnotationValue,
  reportCheck,
} from "#scripts/check-report.ts";
import { fileAtRevision } from "#scripts/file-at-revision.ts";
import { lineColumnAt } from "#scripts/line-column.ts";
import { parseModule } from "#scripts/parse-program.ts";
import {
  gitStdout,
  mergeBaseOrThrow,
  type RunCommand,
} from "#scripts/precommit/git.ts";
import { SOURCE_DIRS } from "#scripts/source-dirs.ts";
import {
  collectGateScriptFiles,
  isGeneratedFile,
} from "#scripts/walk-files.ts";
import { parseJsonOrNull } from "#shared/read-json.ts";
import { dependencyFindings } from "./dependencies.ts";
import type { Finding } from "./finding.ts";
import { typeFindings } from "./types.ts";

const aliases = (text: string): Alias[] =>
  v.parse(AliasesSchema, parseJsonOrNull(text));

const paths = async (run: RunCommand, args: string[]): Promise<string[]> => {
  const text = await gitStdout(run, args, ({ stderr }) => {
    throw new Error(`git ${args[0]} failed: ${stderr.trim()}`);
  });
  return text.split("\0").filter(Boolean);
};

const findings = (file: string, text: string, imports: Alias[]): Finding[] => {
  const parsed = parseModule(file, text);
  return [
    ...dependencyFindings(parsed, imports),
    ...typeFindings(file, parsed.program),
  ];
};

const group = (items: Finding[]) =>
  Map.groupBy(items, ({ rule, key }) => JSON.stringify([rule, key]));

/** Each previous occurrence pays for one use, independent of line order. */
const additions = (base: Finding[], head: Finding[]): Finding[] => {
  const previous = group(base);
  return [...group(head)].flatMap(([key, items]) =>
    items.slice(previous.get(key)?.length ?? 0),
  );
};

interface Project {
  after: Alias[];
  before: Alias[];
  files: string[];
}

type ReadSource = (file: string) => Promise<string>;

const payments = "e2e-payments";

/** A new import target can change the meaning of unchanged source. */
const project = async (
  config: string,
  roots: string[],
  changed: string[],
  read: ReadSource,
  original: (file: string) => Promise<string | undefined>,
  collect: typeof collectGateScriptFiles,
): Promise<Project> => {
  const after = aliases(await read(config));
  const text = changed.includes(config) ? await original(config) : undefined;
  const before = text === undefined ? after : aliases(text);
  if (before !== after && JSON.stringify(before) !== JSON.stringify(after)) {
    const trees = await mapSequential(collect)(roots);
    return { after, before, files: trees.flat() };
  }
  const files = changed.filter(
    (file) =>
      roots.some((root) => file.startsWith(`${root}/`)) &&
      /\.[cm]?tsx?$/.test(file) &&
      !isGeneratedFile(file),
  );
  return { after, before, files };
};

export const checkComplexity = async (
  run: RunCommand,
  output: CheckOutput,
  read: ReadSource,
  collect = collectGateScriptFiles,
): Promise<number> => {
  const base = await mergeBaseOrThrow(run, "type complexity check");
  const original = (file: string) => fileAtRevision(run, base, file);
  const changed = unique([
    ...(await paths(run, [
      "diff",
      "--name-only",
      "--diff-filter=d",
      "-z",
      base,
    ])),
    ...(await paths(run, ["ls-files", "--others", "--exclude-standard", "-z"])),
  ]);
  const main = SOURCE_DIRS.filter((root) => root !== payments);
  const projects = [
    await project("deno.json", main, changed, read, original, collect),
    await project(
      `${payments}/deno.json`,
      [payments],
      changed,
      read,
      original,
      collect,
    ),
  ];
  const scan = async ({ after, before, files }: Project) => {
    const check = async (file: string) => {
      const text = await read(file);
      const head = findings(file, text, after);
      if (head.length === 0) return [];
      const old = await original(file);
      const prior = old === undefined ? [] : findings(file, old, before);
      return additions(prior, head).map(
        ({ message, rule, severity, start }) => {
          const { line } = lineColumnAt(text, start);
          const where = `${escapeAnnotationValue(file)}:${line}`;
          return { severity, text: `${where} [${rule}] ${message}` };
        },
      );
    };
    return (await mapSequential(check)(files)).flat();
  };
  const results = (await mapSequential(scan)(projects)).flat();
  const [errors, warnings] = partition(
    (item: (typeof results)[number]) => item.severity === "error",
  )(results);
  for (const warning of warnings) output.log(`Warning: ${warning.text}`);
  return reportCheck({
    ...output,
    found: errors.map((error) => error.text),
    guide: "scripts/check-type-complexity/",
    noun: "type complexity",
    success: "No new type complexity violations.",
  });
};
