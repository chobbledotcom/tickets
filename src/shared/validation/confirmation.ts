// effects: pure
/** Compare a typed name without case or surrounding space. */
export const verifyIdentifier = (expected: string, provided: string): boolean =>
  expected.trim().toLowerCase() === provided.trim().toLowerCase();
