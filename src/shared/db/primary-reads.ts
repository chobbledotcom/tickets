import { publicPageCache } from "#db/public-page-reads.ts";
import { stateCell } from "#shared/fp-cells.ts";
import { nowMs } from "#shared/now.ts";
import { createBooleanScope } from "#shared/request-scoped.ts";

/** Keep refills on the primary while a nearby replica catches up. */
const PRIMARY_READ_AFTER_WRITE_MS = 30_000;

const primaryReads = createBooleanScope();

/** Run database reads in `work` against the primary. */
export const runWithPrimaryReads = primaryReads.runUnder;

/** Whether reads in the current async scope must use the primary. */
export const mustReadFromPrimary = (): boolean =>
  publicPageCache() !== undefined || primaryReads.read();

/** A cache refill that uses the primary for a short time after invalidation. */
export interface PrimaryCacheRefill {
  afterInvalidation: (readFromPrimary: boolean) => void;
  fetch: <T>(load: () => Promise<T>) => Promise<T>;
  needsPrimary: () => boolean;
}

/** Keep cache refills consistent after a local write without changing callers. */
export const createPrimaryCacheRefill = (
  now: () => number = nowMs,
  catchUpMs: number = PRIMARY_READ_AFTER_WRITE_MS,
): PrimaryCacheRefill => {
  const primaryUntil = stateCell(0);
  const needsPrimary = () => now() < primaryUntil.get();
  return {
    afterInvalidation: (readFromPrimary) => {
      if (readFromPrimary) {
        primaryUntil.update((until) => Math.max(until, now() + catchUpMs));
      }
    },
    fetch: (load) => (needsPrimary() ? runWithPrimaryReads(load) : load()),
    needsPrimary,
  };
};
