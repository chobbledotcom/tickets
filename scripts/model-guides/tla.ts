import { iterateUntil, range } from "#fp";
import { readTlaSource } from "#scripts/tla/source.ts";
import type { TlaToken } from "#scripts/tla-cpd/lex.ts";

/** One top-level operator, with the source text that defines it. */
export type TlaDefinition = {
  readonly name: string;
  readonly line: number;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** Identifiers that occur in the body. Callers keep the known names. */
  readonly references: readonly string[];
};

/** One maintained TLA module, read without the full TLA grammar. */
export type TlaModule = {
  readonly module: string;
  readonly content: string;
  readonly definitions: ReadonlyMap<string, TlaDefinition>;
  readonly extends: readonly string[];
};

type DefinitionStart = {
  readonly nameIndex: number;
  readonly equalityIndex: number;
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

const definitionStarts = (tokens: readonly TlaToken[]): DefinitionStart[] =>
  range(0, tokens.length - 1).flatMap((index) => {
    const equality = equalityIndex(tokens, index);
    return equality === undefined
      ? []
      : [{ equalityIndex: equality, nameIndex: index }];
  });

const referencesBetween = (
  tokens: readonly TlaToken[],
  from: number,
  end: number,
): string[] => {
  const stop = tokens.findIndex(
    (token, index) => index >= from && token.start.position >= end,
  );
  return tokens
    .slice(from, stop)
    .filter((token) => token.kind === "identifier")
    .map((token) => token.text);
};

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
    starts.map((start, position): readonly [string, TlaDefinition] => {
      const token = tokens[start.nameIndex]!;
      const next = starts[position + 1];
      const end =
        next === undefined
          ? endMarker.start.position
          : tokens[next.nameIndex]!.start.position;
      return [
        token.text,
        {
          end,
          line: token.start.line,
          name: token.text,
          references: referencesBetween(tokens, start.equalityIndex + 1, end),
          start: token.start.position,
          text: withoutTrailingNotes(
            content.slice(token.start.position, end).trimEnd(),
          ),
        },
      ];
    }),
  );
  return {
    content,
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
