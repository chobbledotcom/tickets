import { iterateUntil, range } from "#fp";
import type { TlaToken } from "#scripts/tla/lex.ts";
import { readTlaSource } from "#scripts/tla/source.ts";

/** One top-level operator, with the source text that defines it. */
export type TlaDefinition = {
  readonly line: number;
  readonly text: string;
};

/** One maintained TLA module, read without the full TLA grammar. */
export type TlaModule = {
  readonly module: string;
  readonly definitions: ReadonlyMap<string, TlaDefinition>;
  readonly extends: readonly string[];
};

const afterParameters = (tokens: readonly TlaToken[], from: number): number => {
  if (tokens[from]?.text !== "(") return from;
  return iterateUntil({ cursor: from, depth: 0 }, ({ cursor, depth }) => {
    const token = tokens[cursor];
    if (token === undefined) return { done: true, value: from };
    const nextDepth =
      token.text === "(" ? depth + 1 : token.text === ")" ? depth - 1 : depth;
    return nextDepth === 0
      ? { done: true, value: cursor + 1 }
      : { done: false, next: { cursor: cursor + 1, depth: nextDepth } };
  });
};

const equalityIndex = (
  tokens: readonly TlaToken[],
  index: number,
): number | undefined => {
  const token = tokens[index]!;
  if (token.kind !== "identifier" || token.start.column !== 1) return;
  const cursor = afterParameters(tokens, index + 1);
  return tokens[cursor]?.text === "==" ? cursor : undefined;
};

const definitionStarts = (tokens: readonly TlaToken[]): number[] =>
  range(0, tokens.length - 1).filter(
    (index) => equalityIndex(tokens, index) !== undefined,
  );

const trimTrailingLines = (
  lines: readonly string[],
  drop: (line: string) => boolean,
): readonly string[] => {
  const lastKept = lines.findLastIndex((line) => !drop(line));
  return lines.slice(0, lastKept + 1);
};

const withoutTrailingNotes = (text: string): string => {
  const lines = text.split("\n");
  const withoutComments = trimTrailingLines(lines, (line) =>
    /^\s*(?:\\\*|\(\*|\*\))/.test(line),
  );
  if (withoutComments.length === lines.length) return text;
  return trimTrailingLines(withoutComments, (line) => line.trim() === "").join(
    "\n",
  );
};

/** Read the top-level operators and the EXTENDS names of one module.
 *
 * A top-level operator starts at column one. The body ends at the next
 * top-level operator. The checker still decides the full TLA grammar. */
export const readTlaModule = (file: string, content: string): TlaModule => {
  const source = readTlaSource(file, content);
  const tokens = source.tokens;
  const starts = definitionStarts(tokens);
  const endMarker = tokens.at(-1)!;
  const definitions = new Map(
    starts.map((nameIndex, position): readonly [string, TlaDefinition] => {
      const token = tokens[nameIndex]!;
      const next = starts[position + 1];
      const end =
        next === undefined
          ? endMarker.start.position
          : tokens[next]!.start.position;
      return [
        token.text,
        {
          line: token.start.line,
          text: withoutTrailingNotes(
            content.slice(token.start.position, end).trimEnd(),
          ),
        },
      ];
    }),
  );
  return {
    definitions,
    extends: extendsNames(file, content),
    module: source.moduleName,
  };
};

const extendsNames = (file: string, content: string): string[] => {
  const names = [...content.matchAll(/^EXTENDS(?:[ \t]+(.*))?$/gm)].flatMap(
    (match) => {
      const line = (match[1] ?? "").trim();
      if (line === "") return [];
      if (line.endsWith(",")) {
        throw new Error(`${file}: A multi-line EXTENDS is not supported.`);
      }
      return line.split(/\s*,\s*/).filter((name) => name !== "");
    },
  );
  return [...new Set(names)];
};

/** Join the operators that this model defines and the operators that its
 *  local helper modules extend. The model itself wins a repeated name. */
export const definitionIndex = (
  model: TlaModule,
  helpers: readonly TlaModule[],
): ReadonlyMap<string, TlaDefinition> =>
  new Map([
    ...helpers.toReversed().flatMap((helper) => [...helper.definitions]),
    ...model.definitions,
  ]);
