// effects: pure
/** Keep the first answer a call produced and hand it back for the same input,
 * so a repeated input costs one computation. Inputs compare like Map keys do.
 * The keyed sibling of `#fp`'s `once`. */
export const remembered = <In, Out>(
  answer: (input: In) => Out,
): ((input: In) => Out) => {
  const answers = new Map<In, { readonly value: Out }>();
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
