// effects: pure
import { stateCell } from "#shared/fp-cells.ts";

/** Share one in-flight async result, but allow a later call to retry a failure. */
export const onceSuccessful = <T>(fn: () => Promise<T>): (() => Promise<T>) => {
  const pending = stateCell<Promise<T> | null>(null);
  return (): Promise<T> => {
    const current = pending.get();
    if (current !== null) return current;
    const next = fn();
    pending.write(next);
    next.catch(() => {
      pending.write(null);
    });
    return next;
  };
};
