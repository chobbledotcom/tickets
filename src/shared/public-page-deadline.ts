// effects: pure
/** Time limits for an anonymous page. Database changes have their own revision. */
import {
  currentRequestStore,
  withRequestStore,
} from "#shared/request-context.ts";

export interface PublicPageClock {
  at: number;
  localDay?: { date: string; zone: string };
  until: number;
}

/** Start only for a response that can carry a public validator. */
export const beginPublicPageDeadline = (): void =>
  withRequestStore((store) => {
    // single-assignment-ignore: The request owns this clock.
    store.publicPageClock = { at: Date.now(), until: Number.POSITIVE_INFINITY };
  });

export const publicPageClock = (): PublicPageClock | undefined =>
  currentRequestStore()?.publicPageClock;

/** Return the first instant at which the rendered answer can change. */
export const publicPageDeadline = (): number => publicPageClock()?.until ?? 0;

/** The page must see one instant even when a database read spans a cutoff. */
export const publicPageNow = (): number => publicPageClock()?.at ?? Date.now();

export const notePublicPageChange = (at: number): void => {
  const clock = publicPageClock();
  // single-assignment-ignore: Parallel reads share the earliest cutoff.
  if (clock && at < clock.until) clock.until = at;
};

/** A false answer can become true at the cutoff without a database write. */
export const reachedPublicPageCutoff = (
  now: number,
  cutoff: number,
): boolean => {
  if (now < cutoff) notePublicPageChange(cutoff);
  return now >= cutoff;
};
