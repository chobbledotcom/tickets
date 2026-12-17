// effects: pure
import { stateCell } from "#shared/fp-cells.ts";

type Memoizer = <In, Out>(answer: (input: In) => Out) => (input: In) => Out;

/** Keep the first answer a call produced and hand it back for the same input,
 * so a repeated input costs one computation. Inputs compare like Map keys do.
 * The keyed sibling of `#fp`'s `once`. */
export const remembered: Memoizer = (answer) => {
  const answers = new Map<
    Parameters<typeof answer>[0],
    { readonly value: ReturnType<typeof answer> }
  >();
  return (input) => {
    const known = answers.get(input);
    // A stored `undefined` is a real answer. Only an absent key recomputes.
    if (known !== undefined) return known.value;
    const fresh = answer(input);
    // single-assignment-ignore: Caches computed answer in memoization map.
    answers.set(input, { value: fresh });
    return fresh;
  };
};

/** Keep only the most recent input/output pair, recomputing when `input`
 * changes (compared with `Object.is`). Ideal for single-active-locale or
 * single-active-timezone Intl formatters. */
export const memoizeLast: Memoizer = (answer) => {
  const cached = stateCell<{
    readonly input: Parameters<typeof answer>[0];
    readonly value: ReturnType<typeof answer>;
  } | null>(null);
  return (input) => {
    const last = cached.get();
    if (last !== null && Object.is(last.input, input)) return last.value;
    const value = answer(input);
    cached.write({ input, value });
    return value;
  };
};
