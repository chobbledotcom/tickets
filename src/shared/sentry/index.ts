/**
 * The SDK is a large module, so a narrow named-import adapter is dynamically
 * imported on first use, NEVER at module load. That lets the production build
 * remove unused SDK exports, and a deployment without `SENTRY_URL` skips the
 * retained code entirely.
 *
 * Every report includes the site, route, and the same request id that console
 * logs carry. One endpoint serves many sites and still links back to each
 * request.
 */

import { lazyRef } from "#fp";
import { BUILD_COMMIT } from "#shared/build/info.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { getEnv } from "#shared/env.ts";
import { stateCell } from "#shared/fp/cells.ts";
import { type ErrorContext, formatErrorMessage } from "#shared/logger/index.ts";
import { getRequestId, getRequestTrace } from "#shared/request/context.ts";
import { getTracedRoute, getTracedUrl } from "#shared/request/trace.ts";

type SentrySdk = typeof import("#shared/sentry-sdk.ts")["sentrySdk"];
type LoadedSentry = {
  client: ReturnType<SentrySdk["init"]>;
  sdk: SentrySdk;
};

/** The loaded SDK and initialized client, or null while Sentry is off. */
const [getLoadedSentry, setLoadedSentry] = lazyRef<LoadedSentry | null>(
  () => null,
);

/** How long to wait for queued events to reach Sentry before giving up (ms). */
const FLUSH_TIMEOUT_MS = 2000;

/**
 * Build the release identifier Sentry groups events (and source maps) by.
 * Uses the CI commit SHA baked into the build. Returns undefined in dev (empty
 * commit), which Sentry treats as "no release".
 */
export const releaseFromCommit = (commit: string): string | undefined =>
  commit ? `chobble-tickets@${commit}` : undefined;

/** Load and initialize the configured SDK, or return null when Sentry is off. */
const loadSentry = async (): Promise<LoadedSentry | null> => {
  const dsn = getEnv("SENTRY_URL");
  if (!dsn) return null;

  const loaded = getLoadedSentry();
  if (loaded?.sdk.isInitialized()) return loaded;

  const sdk = (await import("#shared/sentry-sdk.ts")).sentrySdk;
  const next = {
    client: sdk.init({
      dsn,
      release: releaseFromCommit(BUILD_COMMIT),
    }),
    sdk,
  };
  setLoadedSentry(next);
  return next;
};

/**
 * Initialize the Sentry SDK. No-op (returns false) when `SENTRY_URL` is unset —
 * without even loading the SDK. Safe to call more than once: only the first
 * call with a DSN loads and initializes.
 */
export const initSentry = async (): Promise<boolean> =>
  (await loadSentry()) !== null;

/** Send a real test error and wait for the Sentry transport to finish. */
export const sendSentryTest = async (): Promise<boolean> => {
  const loaded = await loadSentry();
  if (!loaded) return false;
  const { client, sdk: Sentry } = loaded;

  const eventId = stateCell<string | undefined>(undefined);
  return new Promise<boolean>((resolve) => {
    const stopListening = client.on("afterSendEvent", (event, response) => {
      if (event.event_id !== eventId.get()) return;
      const status = response.statusCode;
      finish(status !== undefined && status >= 200 && status < 300);
    });
    const timeout = setTimeout(() => finish(false), FLUSH_TIMEOUT_MS);
    function finish(accepted: boolean): void {
      clearTimeout(timeout);
      stopListening();
      resolve(accepted);
    }
    eventId.write(
      Sentry.captureException(
        new Error("Test Sentry notification from the admin debug page."),
        {
          level: "error",
          tags: { source: "admin-debug", test: "true" },
        },
      ),
    );
  });
};

/**
 * Per-event tags, so a report can be filtered by class, by site, and by
 * request. `site` names which of our sites reported it, because many sites
 * share one Sentry endpoint. `requestId` is the same four characters the
 * console lines carry, so a report leads back to the log beside it. Empty and
 * missing values are dropped rather than sent as blanks.
 */
const eventTags = (context: ErrorContext): Record<string, string> => {
  const trace = getRequestTrace();
  return Object.fromEntries(
    Object.entries({
      attendeeId: context.attendeeId,
      code: context.code,
      listingId: context.listingId,
      requestId: getRequestId(),
      // The host the visitor actually asked for. Outside a request — boot, a
      // scheduled run — the site's own configured domain, which is the one
      // the ntfy notification titles already use.
      site: trace ? trace.host : getEffectiveDomain(),
      url: getTracedUrl(),
    })
      .filter(([, value]) => value !== undefined && value !== "")
      .map(([key, value]) => [key, String(value)]),
  );
};

/**
 * How to group a report.
 *
 * A report whose caller picked a fingerprint groups by it. A message report
 * has no stack, so Sentry groups it by message text. Our text ends with
 * per-event details like the image, session, or amount. That made
 * one issue per detail: forty separate "Broken image" issues, none of them a
 * place to look. Grouping by the error code and the route puts every one of
 * them in a single issue with forty events.
 * A report that carries an exception with no override keeps the SDK's own
 * stack grouping, which is already the right answer.
 */
const messageFingerprint = (context: ErrorContext): string[] => {
  if (context.fingerprint !== undefined) return context.fingerprint;
  if (context.error !== undefined) return [];
  const trace = getRequestTrace();
  return trace ? [context.code, trace.method, trace.route] : [context.code];
};

/**
 * Forward a classified server error to Sentry, if initialized. Captures the
 * original exception (preserving its stack trace) when one is attached to the
 * context, otherwise sends the formatted message. Resolves after queued events
 * flush so callers can await delivery as request-scoped pending work.
 */
export const captureServerError = async (
  context: ErrorContext,
): Promise<void> => {
  const loaded = getLoadedSentry();
  if (!loaded?.sdk.isInitialized()) return;
  const Sentry = loaded.sdk;

  Sentry.captureReport({
    error: context.error,
    extra: context.detail ? { detail: context.detail } : {},
    fingerprint: messageFingerprint(context),
    message: formatErrorMessage(context),
    tags: eventTags(context),
    transactionName: getTracedRoute(),
  });

  await Sentry.flush(FLUSH_TIMEOUT_MS);
};
