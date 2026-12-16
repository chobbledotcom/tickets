// effects: pure
/**
 * Operator-configurable copy replacements (`I18N_REPLACEMENTS`).
 *
 * This module is pure: it turns a replacement spec into a function that
 * rewrites the translatable copy of a message template. `#shared/i18n.ts`
 * wires it to the environment and the format cache.
 */

// @ts-types="./icu-parser-surface.d.ts"
import {
  isLiteralElement,
  isPluralElement,
  isSelectElement,
  type MessageFormatElement,
  parse,
} from "@formatjs/icu-messageformat-parser";
import { iterateUntil, mapNotNullish, requiredMapValue, uniqueBy } from "#fp";
import { includesAny } from "#fp-strings";
import { stateCell, unfold } from "#shared/fp-cells.ts";
import { escapeRegExp } from "#shared/regexp.ts";
import { requireValue } from "#shared/required-value.ts";

/**
 * A message with neither `{` (ICU placeholder) nor `'` (ICU quote escaping)
 * passes through ICU unchanged. In ICU escaping, `''` renders as `'` and a
 * lone `'` before syntax starts a literal region. Plain messages skip building
 * an `IntlMessageFormat` entirely. Every other syntax character (`}`, `#`, `|`)
 * is already literal outside a placeholder, so this test is exact, not a
 * heuristic.
 */
export const needsIcu = includesAny(["{", "'"]);

/**
 * Rewrites the translatable copy of a message template. An ICU template comes
 * back as a rebranded parse tree, which `IntlMessageFormat` accepts directly —
 * never re-printed to a string, so ICU escaping survives untouched.
 */
export type Replacer = (template: string) => string | MessageFormatElement[];

/** No replacements configured: hand the template straight back, zero overhead. */
const identity: Replacer = (template) => template;

/** Capitalise the first character. The caller guarantees `s` is non-empty. */
const titleCase = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Where the scan through a message's copy currently is. It threads across
 * literal nodes because an ICU argument can split an HTML tag (`<a
 * href="/x/{id}">`) or a `<code>…</code>` example across nodes. Later halves
 * must stay as protected as the first.
 */
type ScanState = {
  /** Inside a `<code>…</code>` example: everything is literal until it closes. */
  inCode: boolean;
  /** Inside an HTML tag whose `>` sits in a later node. */
  inTag: boolean;
  /** The unfinished tag is a `<code …>` opener, so closing it starts a code span. */
  tagIsCode: boolean;
  /** Inside a quoted attribute value, where a `>` is text, not the tag's end. */
  quote: '"' | "'" | null;
};

const freshScan = (): ScanState => ({
  inCode: false,
  inTag: false,
  quote: null,
  tagIsCode: false,
});

/**
 * The index of the `>` that really ends the tag, skipping any `>` inside a
 * quoted attribute value — or -1 when the tag runs past this node. The quote
 * state lives on the scan so a value an ICU argument split stays quoted into
 * the next node.
 */
const nextTagQuote = (
  quote: ScanState["quote"],
  char: string,
): ScanState["quote"] => {
  if (quote) return char === quote ? null : quote;
  return char === '"' || char === "'" ? char : null;
};

const scanTagEnd = (
  copy: string,
  from: number,
  initialQuote: ScanState["quote"],
): { end: number; quote: ScanState["quote"] } =>
  iterateUntil<
    { i: number; quote: ScanState["quote"] },
    { end: number; quote: ScanState["quote"] }
  >({ i: from, quote: initialQuote }, ({ i, quote }) => {
    if (i >= copy.length) return { done: true, value: { end: -1, quote } };
    const char = copy.charAt(i);
    if (!quote && char === ">") return { done: true, value: { end: i, quote } };
    return {
      done: false,
      next: { i: i + 1, quote: nextTagQuote(quote, char) },
    };
  });

const CODE_CLOSE = "</code>";

/** Whether the text starting at an `<` opens a `<code>` example. */
const opensCode = (rest: string): boolean => /^<code\b/i.test(rest);

/** Rewrites a run of plain prose (no tags or code in it). */
type ProseRewriter = (prose: string) => string;

/** Rewrites one literal node's copy, returning the new text and exit state. */
type CopyRewriter = (
  copy: string,
  state: ScanState,
) => { state: ScanState; text: string };

const takeCodeSpan = (copy: string, from: number): number =>
  copy.toLowerCase().indexOf(CODE_CLOSE, from);

/** One scanner move: emitted text, next state, and next index (-1 = end). */
type ScanStep = { next: number; state: ScanState; text: string };

/** Inside a code example: emit it verbatim until (and including) `</code>`. */
const stepCode = (copy: string, i: number, state: ScanState): ScanStep => {
  const end = takeCodeSpan(copy, i);
  if (end === -1) return { next: -1, state, text: copy.slice(i) };
  return {
    next: end + CODE_CLOSE.length,
    state: { ...state, inCode: false },
    text: copy.slice(i, end + CODE_CLOSE.length),
  };
};

const finishTag = (
  prefix: string,
  copy: string,
  tagStart: number,
  scanFrom: number,
  state: ScanState,
  tagIsCode: boolean,
): ScanStep => {
  const { end, quote } = scanTagEnd(copy, scanFrom, state.quote);
  if (end === -1) {
    return {
      next: -1,
      state: { ...state, inTag: true, quote, tagIsCode },
      text: prefix + copy.slice(tagStart),
    };
  }
  return {
    next: end + 1,
    state: { inCode: tagIsCode, inTag: false, quote, tagIsCode: false },
    text: prefix + copy.slice(tagStart, end + 1),
  };
};

/** Inside an unfinished tag: emit it verbatim until (and including) its real `>`. */
const stepTag = (copy: string, i: number, state: ScanState): ScanStep =>
  finishTag("", copy, i, i, state, state.tagIsCode);

/** Rebrand prose up to the next tag, then emit it (or mark it unfinished). */
const stepProse = (
  copy: string,
  i: number,
  state: ScanState,
  rebrandProse: ProseRewriter,
): ScanStep => {
  const open = copy.indexOf("<", i);
  if (open === -1) {
    return { next: -1, state, text: rebrandProse(copy.slice(i)) };
  }
  return finishTag(
    rebrandProse(copy.slice(i, open)),
    copy,
    open,
    open + 1,
    state,
    opensCode(copy.slice(open)),
  );
};

const rebrandLiteral = (
  copy: string,
  rebrandProse: ProseRewriter,
  initialState: ScanState,
): { state: ScanState; text: string } => {
  const finalState = stateCell(initialState);
  // Every step emits at least one character, so a scan terminates cleanly.
  // A -1 means the span runs into a later node.
  const parts = unfold<{ i: number; state: ScanState }, string>(
    { i: 0, state: initialState },
    ({ i, state }) => {
      if (i === -1 || i >= copy.length) {
        finalState.write(state);
        return null;
      }
      const step = state.inCode
        ? stepCode(copy, i, state)
        : state.inTag
          ? stepTag(copy, i, state)
          : stepProse(copy, i, state, rebrandProse);
      return { next: { i: step.next, state: step.state }, value: step.text };
    },
  );
  return { state: finalState.get(), text: parts.join("") };
};

/**
 * The branches of one plural/select are alternatives for the same spot in the
 * message, so each starts from the same scan state. Well-formed copy leaves
 * them all agreeing, and the first branch's exit state carries forward.
 */
const rebrandBranches = (
  options: Record<string, { value: MessageFormatElement[] }>,
  rebrandCopy: CopyRewriter,
  entryState: ScanState,
): {
  options: Record<string, { value: MessageFormatElement[] }>;
  state: ScanState;
} => {
  const results = Object.entries(options).map(([key, branch]) => {
    const next = rebrandIcuNodes(branch.value, rebrandCopy, entryState);
    return [key, { ...branch, value: next.nodes }, next.state] as const;
  });
  const first = requireValue(results[0], "ICU plural/select has no branches");
  return {
    options: Object.fromEntries(results.map(([key, branch]) => [key, branch])),
    state: first[2],
  };
};

const advanceIcuNode = (
  node: MessageFormatElement,
  rebrandCopy: CopyRewriter,
  current: ScanState,
): { node: MessageFormatElement; state: ScanState } => {
  if (isLiteralElement(node)) {
    const next = rebrandCopy(node.value, current);
    return { node: { ...node, value: next.text }, state: next.state };
  }
  if (isPluralElement(node) || isSelectElement(node)) {
    const next = rebrandBranches(node.options, rebrandCopy, current);
    return { node: { ...node, options: next.options }, state: next.state };
  }
  return { node, state: current };
};

/**
 * Rebrand every literal copy node in an ICU template's parse tree, walking into
 * each plural/select branch. Argument names and keywords are other node kinds,
 * so they can never be rewritten.
 */
const rebrandIcuNodes = (
  nodes: readonly MessageFormatElement[],
  rebrandCopy: CopyRewriter,
  initialState: ScanState,
): { nodes: MessageFormatElement[]; state: ScanState } => {
  const state = stateCell(initialState);
  const rewritten = nodes.map((node): MessageFormatElement => {
    const next = advanceIcuNode(node, rebrandCopy, state.get());
    state.write(next.state);
    return next.node;
  });
  return { nodes: rewritten, state: state.get() };
};

/**
 * The match is case-insensitive and by substring, and the output copies the
 * source's capitalisation. Only lowercase and title-case occur in real copy, so
 * the first character decides.
 *
 * Four things stay untouched: HTML tags and attributes (preserving link hrefs),
 * `<code>` examples, ICU syntax, and interpolated values like listing names.
 * Running this on the template BEFORE ICU formatting makes that separation
 * possible.
 *
 * Parsing and regex compilation happen once, so rendering stays a plain format.
 */
export const buildReplacer = (raw: string | undefined): Replacer => {
  if (!raw) return identity;

  const pairs = mapNotNullish(
    (
      pair: string,
    ): readonly [string, { lower: string; title: string }] | null => {
      const [from = "", to = ""] = pair.split("|");
      const search = from.trim().toLowerCase();
      const replace = to.trim().toLowerCase();
      return search && replace
        ? [search, { lower: replace, title: titleCase(replace) }]
        : null;
    },
  )(raw.split(","));
  // First definition of a term wins.
  const map = new Map(
    uniqueBy(
      ([search]: readonly [string, { lower: string; title: string }]) => search,
    )(pairs),
  );
  if (map.size === 0) return identity;

  // Longest terms first so overlapping prefixes match maximally (for example,
  // a configured "foobar" wins over "foo" on the input "foobar").
  const sortedKeys = [...map.keys()].toSorted((a, b) => b.length - a.length);
  const pattern = sortedKeys.map(escapeRegExp).join("|");
  const regex = new RegExp(pattern, "gi");

  const rebrandProse: ProseRewriter = (prose) =>
    prose.replace(regex, (match) => {
      const entry = requiredMapValue(map, match.toLowerCase());
      const first = match.charAt(0);
      return first === first.toLowerCase() ? entry.lower : entry.title;
    });

  const rebrandCopy: CopyRewriter = (copy, state) =>
    rebrandLiteral(copy, rebrandProse, state);

  return (template) => {
    if (!needsIcu(template)) return rebrandCopy(template, freshScan()).text;
    const nodes = parse(template, { ignoreTag: true });
    return rebrandIcuNodes(nodes, rebrandCopy, freshScan()).nodes;
  };
};
