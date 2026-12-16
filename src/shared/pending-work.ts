// effects: pure
/**
 * Request-scoped background work queue
 *
 * Collects promises (webhooks, ntfy, etc.) that fire during a request and
 * must complete before the edge runtime tears down the request context. Bunny
 * Edge Scripting rejects fetch calls sent after the response, with
 * "api limit reached: fetch". The pipeline therefore flushes all pending
 * work in handleRequest's finally block. The queue is a slot on the one
 * request store (#2280). Its lifetime is the request's: the entry composes
 * the exit drain, and the store dies only after that drain finishes.
 */

import { range } from "#fp";
import {
  currentRequestStore,
  requestSlot,
  storeSlot,
} from "#shared/request-context.ts";
import type { ScopeRunner } from "#shared/request-scoped.ts";

const PENDING_SLOT = storeSlot("pending", () => []);

/**
 * Run `fn`, then drain the queue once more on the way out. An error logged
 * *after* the request's own flush (for example while finalising the response)
 * still queues work. Without this drain, work that outlives its request
 * completes during whatever runs next. On Bunny that is a killed fetch, and in
 * tests it causes a sanitizer failure in an unrelated test. The request entry
 * composes this runner around the handler, so the drain runs inside the live
 * request context.
 */
export const runWithPendingWork: ScopeRunner = async (fn) => {
  try {
    return await fn();
  } finally {
    await flushPendingWork();
  }
};

/** True when running inside a request context (i.e. a request). */
export const hasPendingWorkScope = (): boolean =>
  currentRequestStore() !== undefined;

/** Queue a promise that must complete before the response is sent */
export const addPendingWork = (p: PromiseLike<unknown>): void => {
  // single-assignment-ignore: Enqueues pending work promise on request store.
  requestSlot(PENDING_SLOT)?.push(p);
};

/** Each flush round settles everything queued so far, so needing this many
 * rounds means something queues fresh work forever rather than finishing. */
const MAX_FLUSH_ROUNDS = 1_000;

/** Await all queued work. Call before returning the response. Repeats until
 * the queue stays empty. Running work can queue more (a failed job queues its
 * activity-log write), and a single pass leaves those late arrivals unawaited. */
export const flushPendingWork = async (): Promise<void> => {
  const pending = currentRequestStore()?.pending;
  if (!pending) return;
  for (const _round of range(0, MAX_FLUSH_ROUNDS)) {
    if (pending.length === 0) return;
    // single-assignment-ignore: Drains current pending work batch in place.
    await Promise.allSettled(pending.splice(0));
  }
  throw new Error("Pending work kept queueing more work instead of finishing");
};
