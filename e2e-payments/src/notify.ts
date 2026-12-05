/**
 * Ping a configured ntfy URL when a sandbox e2e run fails.
 *
 * Mirrors the app's own `src/shared/ntfy.ts` contract: identify only which
 * harness and target broke, plus the GitHub Actions run URL when present.
 * Never echo free-form failure text (which can hold test emails or scraped
 * page HTML) and never log the configured ntfy URL itself.
 */

import { actionsRunUrl } from "#scripts/github-actions.ts";
import { errorMessage } from "#shared/error-message.ts";
import { config } from "./config.ts";
import { log, warn } from "./log.ts";

const NOTIFY_TIMEOUT_MS = 5_000;

/** What a harness calls with the name of the target that failed. */
export type TargetNotifier = (target: string) => Promise<void>;

/** Build an ntfy failure notifier for one sandbox harness. */
export const failureNotifier =
  (harness: string): TargetNotifier =>
  async (target: string): Promise<void> => {
    const ntfyUrl = config.ntfyUrl;
    if (!ntfyUrl) return;

    const runUrl = actionsRunUrl();
    const headers: Record<string, string> = {
      ...(runUrl ? { Click: runUrl } : {}),
      Tags: "warning",
      Title: `${harness}: ${target} failed`,
    };

    try {
      const res = await fetch(ntfyUrl, {
        body: `${harness} (${target}) failed — see the CI job log/artifacts for details.`,
        headers,
        method: "POST",
        signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
      });
      if (!res.ok) {
        const body = (await res.text()).slice(0, 200);
        warn(`ntfy publish rejected: HTTP ${res.status} ${body}`);
        return;
      }
      log("  notified ntfy of the failure");
    } catch (err) {
      warn(`failed to notify ntfy: ${errorMessage(err)}`);
    }
  };
