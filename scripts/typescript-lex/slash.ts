import { type IterateStep, iterateUntil } from "#fp";

/** Whether a character can begin a word. The `#` is for private names. */
export const WORD_START = /[#$_\p{ID_Start}]/u;

/** Whether a character can be part of a word. */
export const WORD_PART = /(?:[$_\p{ID_Continue}]|\u200C|\u200D)/u;

const ENDS_A_VALUE = new Set(
  ") ++ -- ] } ID NUM RE STR false null this true undefined".split(" "),
);

const HEADER_WORDS = new Set(["for", "if", "while"]);

const BLOCK_BRACE_AFTER = new Set([
  "",
  ...") ; { } => ID catch do else finally try".split(" "),
]);

export type ScanStep<State, Value> = (
  state: State,
  done: (value: Value) => IterateStep<State, Value>,
  next: (state: State) => IterateStep<State, Value>,
) => IterateStep<State, Value>;

export const scanSteps = <State, Value>(
  initial: State,
  step: ScanStep<State, Value>,
): Value =>
  iterateUntil(initial, (state) =>
    step(
      state,
      (value) => ({ done: true, value }),
      (next) => ({ done: false, next }),
    ),
  );

const walkBack = <State extends { index: number }, Value>(
  initial: State,
  onStart: (state: State) => Value,
  step: ScanStep<State, Value>,
): Value =>
  scanSteps(initial, (state, done, next) =>
    state.index < 0 ? done(onStart(state)) : step(state, done, next),
  );

const matchingOpener =
  (closes: string, opens: string) =>
  (tokens: readonly string[]): number =>
    walkBack(
      { depth: 0, index: tokens.length - 1 },
      () => -1,
      ({ depth, index }, done, next) => {
        const token = tokens[index];
        const withClose = token === closes ? depth + 1 : depth;
        if (token !== opens) {
          return next({ depth: withClose, index: index - 1 });
        }
        const nextDepth = withClose - 1;
        return nextDepth === 0
          ? done(index)
          : next({ depth: nextDepth, index: index - 1 });
      },
    );

const parenOpensAt = matchingOpener(")", "(");
const bracketOpensAt = matchingOpener("]", "[");
const braceOpensAt = matchingOpener("}", "{");

const closesAHeader = (tokens: readonly string[]): boolean => {
  const at = parenOpensAt(tokens);
  if (at === -1) return false;
  const word = tokens[at - 1] ?? "";
  if (word !== "await") return HEADER_WORDS.has(word);
  return tokens[at - 2] === "for";
};

const LABEL_PARTS = new Set([".", "ID", "NUM", "STR", "case", "default"]);

const beforeBracketed = (
  openerAt: (tokens: readonly string[]) => number,
  tokens: readonly string[],
  from: number,
): number => {
  const open = openerAt(tokens.slice(0, from + 1));
  return open === -1 ? -1 : open - 1;
};

/** Step back across one label part or one balanced group. */
const stepBackOverLabel = (
  tokens: readonly string[],
  index: number,
): number => {
  const token = tokens[index] as string;
  if (token === ")") return beforeBracketed(parenOpensAt, tokens, index);
  if (token === "]") return beforeBracketed(bracketOpensAt, tokens, index);
  return LABEL_PARTS.has(token) ? index - 1 : index;
};

/** Whether the brace at `at` opens statements rather than a value. */
const braceOpensABlock = (tokens: readonly string[], at: number): boolean => {
  const before = tokens[at - 1] ?? "";
  if (before !== ":") return BLOCK_BRACE_AFTER.has(before);
  const { clause, index } = walkBack(
    { clause: false, index: at - 2 },
    (state) => state,
    ({ clause, index }, done, next) => {
      const stepped = stepBackOverLabel(tokens, index);
      if (stepped === index) return done({ clause, index });
      return next({
        clause:
          clause || tokens[index] === "case" || tokens[index] === "default",
        index: stepped,
      });
    },
  );
  if (clause) return true;
  const beforeLabel = tokens[index] ?? "";
  if (beforeLabel === "?" || beforeLabel === ",") return false;
  if (beforeLabel === "{") return braceOpensABlock(tokens, index);
  if (beforeLabel === "}") {
    return !braceEndedAValue(tokens.slice(0, index + 1));
  }
  return true;
};

const braceEndedAValue = (tokens: readonly string[]): boolean => {
  const at = braceOpensAt(tokens);
  return at === -1 ? true : !braceOpensABlock(tokens, at);
};

/** Words a name can also be, so a slash straight after one divides: an
 * identifier sits there, while every keyword spelling demands a name or
 * a type after it, never a pattern. `await`, `yield`, and `of` stay out —
 * each can take a pattern as its operand. */
const NAME_LIKE = new Set(
  "abstract accessor as async declare from infer is keyof module namespace out override private protected public readonly satisfies static type".split(
    " ",
  ),
);

/** Whether the final token ends a value, so a slash after it divides. */
export const endsAValue = (tokens: readonly string[]): boolean => {
  const before = tokens[tokens.length - 1] ?? "";
  if (before === ")") return !closesAHeader(tokens);
  if (before === "}") return braceEndedAValue(tokens);
  if (before === "!") return endsAValue(tokens.slice(0, -1));
  return NAME_LIKE.has(before) || ENDS_A_VALUE.has(before);
};
