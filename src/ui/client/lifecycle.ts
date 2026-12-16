// effects: pure
/// <reference lib="dom" />
/**
 * Small browser-side lifecycle helpers for timers, abortable fetches,
 * latest-wins request sequencing, and coalesced single-flight async runners.
 */

import { makeCounter } from "#shared/counter.ts";
import { recordCell, stateCell } from "#shared/fp-cells.ts";

/** One single-active timeout handle: scheduling replaces any pending timer. */
export interface TimerSlot {
  cancel: () => void;
  schedule: (fn: () => void, delayMs: number) => void;
}

/** Create a single-slot timer that cancels any prior timer on reschedule. */
export const createTimerSlot = (): TimerSlot => {
  const active = stateCell<ReturnType<typeof setTimeout> | null>(null);
  const cancel = (): void => {
    const timer = active.get();
    if (timer === null) return;
    clearTimeout(timer);
    active.write(null);
  };
  return {
    cancel,
    schedule: (fn, delayMs) => {
      cancel();
      active.write(
        setTimeout(() => {
          active.write(null);
          fn();
        }, delayMs),
      );
    },
  };
};

/** One single-active AbortController: starting a new call aborts the old one. */
export interface AbortSlot {
  abort: () => boolean;
  finish: (controller: AbortController) => boolean;
  isActive: () => boolean;
  replace: () => AbortController;
}

/** Create a single-slot AbortController manager for in-flight requests. */
export const createAbortSlot = (): AbortSlot => {
  const active = stateCell<AbortController | null>(null);
  return {
    abort: () => {
      const current = active.get();
      if (current === null) return false;
      active.write(null);
      current.abort();
      return true;
    },
    finish: (controller) => {
      if (active.get() !== controller) return false;
      active.write(null);
      return true;
    },
    isActive: () => active.get() !== null,
    replace: () => {
      active.get()?.abort();
      const next = new AbortController();
      active.write(next);
      return next;
    },
  };
};

/** Monotonic token gate so stale async responses are ignored. */
export interface RequestGate {
  isCurrent: (token: number) => boolean;
  next: () => number;
}

/** Create a latest-wins request token gate. */
export const createRequestGate = (): RequestGate => {
  const counter = makeCounter(1);
  const latest = stateCell(0);
  return {
    isCurrent: (token) => latest.get() === token,
    next: () => latest.write(counter.next()),
  };
};

/** Coalesced single-flight async runner: concurrent triggers schedule at most
 * one trailing re-run after the current run finishes. */
export const createCoalescedRunner = (
  run: () => Promise<void>,
): (() => Promise<void>) => {
  const state = recordCell({ queued: false, running: false });
  return async (): Promise<void> => {
    if (state.get().running) {
      state.patch({ queued: true });
      return;
    }
    state.patch({ running: true });
    try {
      do {
        state.patch({ queued: false });
        await run();
      } while (state.get().queued);
    } finally {
      state.patch({ queued: false, running: false });
    }
  };
};
