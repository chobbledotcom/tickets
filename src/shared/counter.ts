// effects: pure
/**
 * A number that only moves forward. A caller that hands out ids calls `next`.
 * A caller that guards against a race reads `current` before the work, calls
 * `next` when the guarded state changes, and compares `current` afterwards.
 */

/** A counter. `current` is the value that the next `next` call returns. */
export interface Counter {
  current: () => number;
  /** Returns the current value, then moves the counter on by one. */
  next: () => number;
}

/** A counter that starts at `start`. */
export const makeCounter = (start = 0): Counter => {
  // single-assignment-ignore: this one variable is the state of every counter
  let value = start;
  return {
    current: () => value,
    next: () => {
      const issued = value;
      value = issued + 1;
      return issued;
    },
  };
};
