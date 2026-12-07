/** Small process/timing helpers shared across the harness. */

import type { ChildProcess } from "node:child_process";
import { delay } from "#shared/now.ts";

/** The allowance for one health probe while something starts up. */
const HEALTH_PROBE_TIMEOUT_MS = 5_000;

/** Return 1-based attempt numbers `[1, 2, ..., count]` for bounded retry loops. */
export const attemptNumbers = (count: number): number[] =>
  Array.from({ length: count }, (_, i) => i + 1);

/**
 * Probe `${baseUrl}/health` once within the remaining deadline. Uses a
 * cancellable AbortController timer so fast responses and errors never leave a
 * pending timer resource behind.
 */
export const probeHealthUrl = async (
  baseUrl: string,
  deadline: number,
): Promise<boolean> => {
  const remaining = Math.max(
    0,
    Math.min(HEALTH_PROBE_TIMEOUT_MS, deadline - Date.now()),
  );
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  try {
    const res = await fetch(`${baseUrl}/health`, {
      signal: controller.signal,
    });
    const ok = res.ok;
    await res.body?.cancel();
    return ok;
  } catch {
    // target not ready yet
    return false;
  } finally {
    clearTimeout(timer);
  }
};

/** Poll until `check` returns a value or the deadline passes. */
export const pollUntil = async <Value>(
  timeoutMs: number,
  check: (deadline: number) => Promise<Value | null>,
  intervalMs = 1_000,
): Promise<Value | null> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check(deadline);
    if (value !== null) return value;
    await delay(intervalMs);
  }
  return null;
};

/** Track a child process's first error or exit event as a diagnostic reason. */
export const watchChildExit = (
  child: ChildProcess,
  onNonZeroExit?: (code: number) => void,
): (() => string | null) => {
  // single-assignment-ignore: records child process exit reason
  let exitReason: string | null = null;
  child.once("error", (err) => {
    exitReason = `failed to spawn: ${err.message}`;
  });
  child.once("exit", (code, signal) => {
    exitReason = `exited (code=${code ?? "null"}, signal=${signal ?? "null"})`;
    if (code && code !== 0 && onNonZeroExit) onNonZeroExit(code);
  });
  return () => exitReason;
};

/** Poll a spawned child's readiness until it becomes healthy, exits early, or times out. */
export const waitForChildReady = async <Value>(options: {
  exitReason: () => string | null;
  formatExit: (exited: string) => string;
  formatTimeout: () => string;
  intervalMs: number;
  probe: (deadline: number) => Promise<Value | null>;
  stop: () => Promise<void>;
  timeoutMs: number;
}): Promise<{ ok: true; value: Value } | { ok: false; reason: string }> => {
  const deadline = Date.now() + options.timeoutMs;
  while (Date.now() < deadline) {
    const exited = options.exitReason();
    if (exited !== null) {
      await options.stop();
      return { ok: false, reason: options.formatExit(exited) };
    }
    const ready = await options.probe(deadline);
    if (ready !== null) return { ok: true, value: ready };
    await delay(options.intervalMs);
  }
  await options.stop();
  return { ok: false, reason: options.formatTimeout() };
};

/**
 * Graceful child-process shutdown: resolve on exit, SIGTERM, then hard SIGKILL
 * after a grace period so a stuck child can never hang teardown.
 */
export const stopChild =
  (child: ChildProcess, graceMs = 3_000): (() => Promise<void>) =>
  () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve();
    }
    return new Promise<void>((resolveP) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolveP();
      }, graceMs);
      child.once("exit", () => {
        clearTimeout(timer);
        resolveP();
      });
      child.kill("SIGTERM");
    });
  };
