import { isOneOf, mapNotNullish } from "#fp";
import { collectItems, stateCell } from "#scripts/fp.ts";
import { SYNTAX_WORDS } from "#scripts/syntax-words.ts";
import {
  endsAValue,
  type ScanStep,
  scanSteps,
  WORD_PART,
  WORD_START,
} from "#scripts/typescript-lex/slash.ts";
import { topLevelCommas } from "#shared/top-level-commas.ts";

const scanForward = (
  content: string,
  start: number,
  step: ScanStep<number, number>,
): number =>
  scanSteps(start, (index, done, next) =>
    index < content.length ? step(index, done, next) : done(content.length),
  );

/** The character at `index` as one whole letter, so a wider one is one item
 * to the scanner rather than two surrogate halves. */
const charAt = (content: string, index: number): string =>
  String.fromCodePoint(content.codePointAt(index)!);

/** Whether `character` belongs to the word an apostrophe may close. A
 * surrogate half belongs, so a wider letter joins its word too. */
const isWordUnit = (character: string): boolean =>
  WORD_PART.test(character) || (character >= "\uD800" && character <= "\uDFFF");

/** In TSX text, a word's apostrophe is punctuation, not a string
 * delimiter. The one exception is a keyword a literal can start after:
 * `return'…'` is a tightly-spelled string, `It's` is text. */
const isQuoteAt = (content: string, index: number): boolean => {
  const quote = content[index];
  if (quote === '"' || quote === "`") return true;
  if (quote !== "'") return false;
  const start = scanSteps<number, number>(index, (cursor, done, next) =>
    cursor > 0 && isWordUnit(content[cursor - 1]!)
      ? next(cursor - 1)
      : done(cursor),
  );
  const word = content.slice(start, index);
  return word === "" || SYNTAX_WORDS.has(word);
};

const isLineTerminator = isOneOf(["\n", "\r", "\u2028", "\u2029"]);

/** A character that doubles into `++` or `--`. */
const STEP_CHANGE = isOneOf(["+", "-"]);

/** Skip a comment at `start`, or return `start` when none starts there. */
export const skipComment = (content: string, start: number): number => {
  if (content.startsWith("//", start)) {
    return scanForward(content, start + 2, (index, done, next) => {
      const character = content[index] as string;
      if (character === "\r" && content[index + 1] === "\n") {
        return done(index + 1);
      }
      return isLineTerminator(character) ? done(index) : next(index + 1);
    });
  }
  if (content.startsWith("/*", start)) {
    const close = content.indexOf("*/", start + 2);
    return close === -1 ? content.length : close + 2;
  }
  return start;
};

type RunMove = "close" | number | null;

/** Walk one escaped run until its reader closes it or jumps over nested code. */
const runEnd = (
  content: string,
  start: number,
  moveAt: (index: number) => RunMove,
): number =>
  scanForward(content, start + 1, (index, done, next) => {
    if (content[index] === "\\") return next(index + 2);
    const move = moveAt(index);
    return move === "close" ? done(index + 1) : next(move ?? index + 1);
  });

const quotedEnd = (content: string, start: number, quote: string): number =>
  runEnd(content, start, (index) =>
    content[index] === quote ? "close" : null,
  );

type RegexBodyStep = "close" | "escape" | "reject" | "stay";

const regexBodyStep = (
  character: string | undefined,
  inClass: boolean,
): RegexBodyStep => {
  if (isLineTerminator(character)) return "reject";
  if (character === "\\") return "escape";
  if (character === "/" && !inClass) return "close";
  return "stay";
};

const classAfter = (
  character: string | undefined,
  inClass: boolean,
): boolean => (character === "[" ? true : character === "]" ? false : inClass);

/** Just past a regex body's closing slash. */
const regexBodyEnd = (content: string, start: number): number =>
  scanSteps(
    { escaped: false, inClass: false, offset: start + 1 },
    ({ escaped, inClass, offset }, done, next) => {
      if (offset >= content.length) return done(content.length);
      const character = charAt(content, offset);
      const step: RegexBodyStep = escaped
        ? "stay"
        : regexBodyStep(character, inClass);
      if (step === "reject") return done(start + 1);
      if (step === "close") return done(offset + 1);
      return next({
        escaped: step === "escape",
        inClass: escaped ? inClass : classAfter(character, inClass),
        offset: offset + character.length,
      });
    },
  );

const LOWERCASE_FLAGS = /^[a-z]*/;

/** Just past a regex and its flags, or null when the slash divides. */
const regexEnd = (content: string, start: number): number | null => {
  const bodyEnd = regexBodyEnd(content, start);
  if (bodyEnd === start + 1) return null;
  const flags = LOWERCASE_FLAGS.exec(content.slice(bodyEnd));
  return bodyEnd + flags![0].length;
};

/** One stretch of source text that executable code does not read directly. */
export interface LexicalSpan {
  end: number;
  kind: "comment" | "regex" | "string";
  start: number;
}

interface Step {
  context?: readonly string[];
  next: number;
  span?: LexicalSpan;
  tokens: readonly string[];
}

type StepReader<Result extends Step | null> = (
  content: string,
  index: number,
  context: readonly string[],
) => Result;

interface ScanResult {
  end: number;
  spans: LexicalSpan[];
  tokens: string[];
}

const NUMBER_PART = /^(?:[eE][+-]|[0-9a-fA-FoOxXbBnE._])/;

const startsNumber = (content: string, index: number): boolean =>
  /[0-9]/.test(content[index] as string) ||
  (content[index] === "." && /[0-9]/.test(content[index + 1] ?? ""));

const numberStep = (content: string, start: number): Step => ({
  next: scanSteps({ dots: 0, index: start }, ({ dots, index }, done, next) => {
    if (index >= content.length) return done(index);
    const read = content.slice(start, index);
    const takesDecimal =
      dots === 0 &&
      !/[eE]/.test(read) &&
      !read.endsWith("n") &&
      !/^0[xXoObB]/.test(read);
    const isDot = content[index] === ".";
    if (isDot && !takesDecimal) return done(index);
    const part = NUMBER_PART.exec(content.slice(index));
    if (part === null) return done(index);
    return next({
      dots: isDot ? dots + 1 : dots,
      index: index + part[0].length,
    });
  }),
  tokens: ["NUM"],
});

/** Read one source word as a keyword or a chosen name. */
const wordStep = (
  content: string,
  start: number,
  context: readonly string[],
): Step => {
  const end = scanForward(content, start, (index, done, next) => {
    const character = charAt(content, index);
    return index > start && !WORD_PART.test(character)
      ? done(index)
      : next(index + character.length);
  });
  const word = content.slice(start, end);
  return {
    next: end,
    tokens: [SYNTAX_WORDS.has(word) && context.at(-1) !== "." ? word : "ID"],
  };
};

/** Read a template and the executable code in each interpolation. */
function templateStep(content: string, start: number): Step {
  const end = stateCell(start);
  const groups = collectItems<readonly string[]>((emit) => {
    const moveAt = (index: number): RunMove => {
      if (content[index] === "`") return "close";
      if (content[index] === "$" && content[index + 1] === "{") {
        const group = scanCode(content, index + 2, true, ["="]);
        emit(group.tokens);
        return group.end;
      }
      return null;
    };
    end.write(runEnd(content, start, moveAt));
  });
  const next = end.get();
  return {
    context: ["STR"],
    next,
    span: { end: next, kind: "string", start },
    tokens: ["STR", ...groups.flat()],
  };
}

const commentStep = (content: string, index: number): Step | null => {
  const end = skipComment(content, index);
  return end === index
    ? null
    : {
        next: end,
        span: { end, kind: "comment", start: index },
        tokens: [],
      };
};

/** A JSX closing tag, or a comparison's pattern: `</name>` is a tag only
 * when no slash follows the `>`, because that slash would be the pattern's
 * own closing one. */
const startsJsxClose = (content: string, index: number): boolean =>
  /^\/(?:[$_.:\-\p{ID_Continue}]+\s*)?>(?!\/)/u.test(content.slice(index));

const regexStep: StepReader<Step | null> = (content, index, context) => {
  if (
    content[index] !== "/" ||
    (content[index - 1] === "<" && startsJsxClose(content, index)) ||
    endsAValue(context)
  ) {
    return null;
  }
  const end = regexEnd(content, index);
  return end === null
    ? { context: ["ID"], next: index + 1, tokens: ["/"] }
    : {
        next: end,
        span: { end, kind: "regex", start: index },
        tokens: ["RE"],
      };
};

const stringStep = (content: string, index: number): Step | null => {
  if (!isQuoteAt(content, index)) return null;
  const character = content[index] as string;
  if (character === "`") return templateStep(content, index);
  const end = quotedEnd(content, index, character);
  return {
    next: end,
    span: { end, kind: "string", start: index },
    tokens: ["STR"],
  };
};

const stepAt: StepReader<Step> = (content, index, context) => {
  const character = charAt(content, index);
  if (/\s/.test(character)) {
    return { next: index + character.length, tokens: [] };
  }
  const lexical =
    commentStep(content, index) ??
    regexStep(content, index, context) ??
    stringStep(content, index);
  if (lexical !== null) return lexical;
  if (startsNumber(content, index)) return numberStep(content, index);
  if (WORD_START.test(character)) return wordStep(content, index, context);
  if (character === "=" && content[index + 1] === ">") {
    return { next: index + 2, tokens: ["=>"] };
  }
  if (STEP_CHANGE(character) && content[index + 1] === character) {
    return { next: index + 2, tokens: [character + character] };
  }
  return { next: index + character.length, tokens: [character] };
};

const nextDepth = (
  stopsAtBrace: boolean,
  depth: number,
  character: string,
  oneCharacterStep: boolean,
): number => {
  if (!stopsAtBrace || !oneCharacterStep) return depth;
  if (character === "{") return depth + 1;
  if (character === "}") return depth - 1;
  return depth;
};

/** Scan executable code, optionally up to one interpolation's closing brace. */
function scanCode(
  content: string,
  start: number,
  stopsAtBrace: boolean,
  initialContext: readonly string[] = [],
): ScanResult {
  const context = [...initialContext];
  const end = stateCell(content.length);
  const steps = collectItems<Step>((emit) => {
    const advance: ScanStep<{ depth: number; index: number }, number> = (
      { depth, index },
      done,
      next,
    ) => {
      if (index >= content.length) return done(content.length);
      const character = content[index] as string;
      if (stopsAtBrace && character === "}" && depth === 0) {
        return done(index + 1);
      }
      const step = stepAt(content, index, context);
      emit(step);
      // single-assignment-ignore: accumulates lexer context tokens in O(n)
      context.push(...(step.context ?? step.tokens));
      return next({
        depth: nextDepth(
          stopsAtBrace,
          depth,
          character,
          step.next === index + 1,
        ),
        index: step.next,
      });
    };
    end.write(scanSteps({ depth: 0, index: start }, advance));
  });
  return {
    end: end.get(),
    spans: mapNotNullish((step: Step) => step.span)(steps),
    tokens: steps.flatMap((step) => step.tokens),
  };
}

/** Skip a string or template, or return `start` when no string starts there. */
export const skipString = (content: string, start: number): number => {
  const quote = content[start];
  if (!isQuoteAt(content, start) || quote === undefined) return start;
  return quote === "`"
    ? templateStep(content, start).next
    : quotedEnd(content, start, quote);
};

/** Skip a comment or string, or return `start` for executable code. */
export const skipCommentOrString = (content: string, start: number): number => {
  const pastComment = skipComment(content, start);
  return pastComment === start ? skipString(content, start) : pastComment;
};

/** The index of the `}` that closes the interpolation opening at `start`,
 * or the last index when the braces never close. The walk is the scan
 * `templateStep` runs over the same text, so a regex literal, a comment, or
 * a nested template inside counts as one stretch and keeps its braces out
 * of the count. */
export const interpolationEnd = (content: string, start: number): number =>
  scanCode(content, start, true, ["="]).end - 1;

/** Every comment, string, template, and regular expression in source order. */
export function* lexicalSpans(content: string): Generator<LexicalSpan> {
  yield* scanCode(content, 0, false).spans;
}

/** Just the comments, after the same complete lexical scan. */
export function* commentSpans(content: string): Generator<LexicalSpan> {
  for (const span of lexicalSpans(content)) {
    if (span.kind === "comment") yield span;
  }
}

/** The source text of every string and template literal, in order. */
export const stringSpanTexts = (content: string): string[] =>
  [...lexicalSpans(content)]
    .filter((span) => span.kind === "string")
    .map((span) => content.slice(span.start, span.end));

const blankSelectedSpans = (
  content: string,
  spans: readonly LexicalSpan[],
): string => {
  const starts = [0, ...spans.map((span) => span.end)];
  const ends = [...spans.map((span) => span.start), content.length];
  return starts
    .flatMap((start, index) => {
      const span = spans[index];
      const code = content.slice(start, ends[index]);
      return span === undefined
        ? [code]
        : [
            code,
            content
              .slice(span.start, span.end)
              .replace(/[^\n\r\u2028\u2029]/g, " "),
          ];
    })
    .join("");
};

/** Replace lexical spans with spaces while every line offset stays fixed. */
export const blankSpans = (content: string, blankStrings: boolean): string =>
  blankSelectedSpans(
    content,
    [...lexicalSpans(content)].filter(
      (span) => blankStrings || span.kind !== "string",
    ),
  );

/** One lexical scan producing code (comments and regex blanked), blank (strings
 * blanked too), and the raw spans for call-argument scanners. */
export const blankedViews = (
  source: string,
): { blank: string; code: string; spans: LexicalSpan[] } => {
  const spans = [...lexicalSpans(source)];
  return {
    blank: blankSelectedSpans(source, spans),
    code: blankSelectedSpans(
      source,
      spans.filter((span) => span.kind !== "string"),
    ),
    spans,
  };
};

/** One body with every chosen word and literal reduced to its shape token. */
export const shapeOf = (content: string): string[] =>
  scanCode(content, 0, false).tokens;

/** One call argument: its trimmed source text and its start offset. */
export interface CallArgument {
  start: number;
  text: string;
}

const sliceArgument = (
  code: string,
  from: number,
  to: number,
): CallArgument => {
  const raw = code.slice(from, to);
  const trimmedStart = raw.trimStart();
  return {
    start: from + (raw.length - trimmedStart.length),
    text: trimmedStart.trimEnd(),
  };
};

/**
 * The top-level arguments of the call whose `(` sits at `open`, plus whether a
 * matching closer appeared before the end of `blank`. Structure is read from
 * `blank` (comments and strings blanked) while each argument is sliced from
 * `code` (strings intact).
 */
export const callArguments = (
  code: string,
  blank: string,
  open: number,
): { args: CallArgument[]; closed: boolean } => {
  const { commas, end } = topLevelCommas(blank, {
    closers: ")]}",
    openers: "([{",
    start: open + 1,
    stopWhenClosed: true,
  });
  const starts = [open + 1, ...commas.map((comma) => comma + 1)];
  const args = commas.map((comma, index) =>
    sliceArgument(code, starts[index]!, comma),
  );
  const last = sliceArgument(code, starts[commas.length]!, end);
  return {
    args: last.text === "" ? args : [...args, last],
    closed: end < blank.length && blank[end] === ")",
  };
};
