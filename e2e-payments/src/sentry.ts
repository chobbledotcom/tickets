/**
 * Report sandbox harness failures and crashes to the bug catcher (Sentry).
 *
 * A crash sends the exception itself so the bug catcher groups by stack. A
 * planned failure (a provider refusal or failed scenario) sends a message with
 * a stable harness/target fingerprint and concise failure lines in `extra`.
 * Unset SENTRY_URL means no report — the failed CI job still exits non-zero.
 */

import { actionsRunUrl } from "#scripts/github-actions.ts";
import { errorMessage } from "#shared/error-message.ts";
import { type ServerReport, sentrySdk } from "#shared/sentry-sdk.ts";
import { config } from "./config.ts";
import { log, warn } from "./log.ts";

/** How long to wait for queued reports to reach the bug catcher (ms). */
const SENTRY_FLUSH_TIMEOUT_MS = 5_000;

/** Extra metadata common to every bug-catcher report. */
const runExtras = (details: readonly string[] = []): Record<string, string> => {
  const runUrl = actionsRunUrl();
  return {
    ...(details.length > 0 ? { failures: details.join("\n") } : {}),
    ...(runUrl ? { runUrl } : {}),
  };
};

/** Initialize the SDK once, send one report, and flush before process exit. */
const sendReport = async (
  kind: "crash" | "failure",
  report: ServerReport,
): Promise<void> => {
  const dsn = config.sentryUrl;
  if (!dsn) return;

  try {
    if (!sentrySdk.isInitialized()) {
      sentrySdk.init({ dsn, release: undefined });
    }
    sentrySdk.captureReport(report);
    const delivered = await sentrySdk.flush(SENTRY_FLUSH_TIMEOUT_MS);
    if (delivered) {
      log(`  reported the ${kind} to the bug catcher`);
    } else {
      warn(`the bug catcher did not confirm the ${kind} report`);
    }
  } catch (err) {
    warn(`failed to report to the bug catcher: ${errorMessage(err)}`);
  }
};

/** Report one uncaught crash so the bug catcher groups by its stack trace. */
export const reportCrash = (
  harness: string,
  target: string,
  error: unknown,
): Promise<void> =>
  sendReport("crash", {
    error,
    extra: runExtras(),
    fingerprint: [],
    message: errorMessage(error),
    tags: { harness, target },
    transactionName: undefined,
  });

/** Report one planned leg or scenario failure, grouped per harness and target. */
export const reportFailure = (
  harness: string,
  target: string,
  message: string,
  details: readonly string[] = [],
): Promise<void> =>
  sendReport("failure", {
    error: undefined,
    extra: runExtras(details),
    fingerprint: ["sandbox-e2e-failure", harness, target],
    message,
    tags: { harness, target },
    transactionName: undefined,
  });
