// effects: pure
/** Run `action` and return its value, or null when it throws. */
export const tryOrNull = <T>(action: () => T): T | null => {
  try {
    return action();
  } catch {
    return null;
  }
};

/** Whether `action` completes without throwing — the contract behind every
 * format-and-validity check that answers only "usable or not": a thrown
 * answer is the check's documented "no". */
export const succeeds = (action: () => unknown): boolean => {
  try {
    action();
    return true;
  } catch {
    return false;
  }
};
