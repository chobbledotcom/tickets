/**
 * The shared failure boundary for sandbox harness entrypoints.
 *
 * Both planned failures (a leg the provider refused, a failed scenario) and
 * uncaught crashes log the failure, alert the configured bug catcher and ntfy
 * topic, and set the failure exit status.
 */

import { fail } from "./log.ts";
import { failureNotifier } from "./notify.ts";
import { reportCrash, reportFailure } from "./sentry.ts";

/** Alert callbacks for one sandbox harness. */
export interface SandboxAlerts {
  onCrash: (error: unknown) => Promise<void>;
  onFailure: (message: string, details?: readonly string[]) => Promise<void>;
}

/** Build paired Sentry and ntfy alerts for one sandbox harness. */
export const sandboxAlerts = (
  harness: string,
  target: () => string,
): SandboxAlerts => {
  const notifyNtfy = failureNotifier(harness);
  return {
    onCrash: async (error) => {
      const liveTarget = target();
      await Promise.allSettled([
        reportCrash(harness, liveTarget, error),
        notifyNtfy(liveTarget),
      ]);
    },
    onFailure: async (message, details = []) => {
      const liveTarget = target();
      await Promise.allSettled([
        reportFailure(harness, liveTarget, message, details),
        notifyNtfy(liveTarget),
      ]);
    },
  };
};

/** Report a failed run's message, run any alert callback, and set exit status 1. */
export const failRun = async (
  message: string,
  notify?: () => Promise<void>,
): Promise<void> => {
  fail(message);
  if (notify) {
    await notify().catch(() => {
      // The run already failed; a failed alert must not mask it.
    });
  }
  // single-assignment-ignore: sets Node process exit code for failed run
  process.exitCode = 1;
};

/** Run a harness main; a crash alerts and fails the run once. */
export const runHarness = (
  main: () => Promise<void>,
  onCrash: (error: unknown) => Promise<void>,
): Promise<void> =>
  main().catch(async (err) => {
    await onCrash(err).catch(() => {
      // The run already failed; a failed report must not mask the crash.
    });
    await failRun(
      err instanceof Error ? (err.stack ?? err.message) : String(err),
    );
  });
