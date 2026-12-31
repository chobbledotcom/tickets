// effects: pure
import { parseAcceptLanguage } from "#i18n";
import { runWithPendingWork } from "#shared/pending-work.ts";
import { runWithRequestContext } from "#shared/request-context.ts";
import type { PromiseTask } from "#shared/request-scoped.ts";
import { runWithSubrequestBudget } from "#shared/subrequest-budget.ts";

/**
 * Run one response builder inside the one request context. The context carries
 * the facts the request sets once. Every per-request store (cache, query log,
 * settings audit, flash, session, CSRF token, saved form, footer marker,
 * pending-work queue) is a slot on it. The subrequest budget wraps the
 * context: queued pending work flushes as the context unwinds, and the wrap
 * keeps that flush inside the request's allowance.
 */
export const runWithRequestScopes = <T>(
  request: Request,
  clientIp: string,
  fn: PromiseTask<T>,
): Promise<T> => {
  const locale = parseAcceptLanguage(request.headers.get("accept-language"));
  return runWithSubrequestBudget(() =>
    runWithRequestContext(request, { clientIp, locale }, () =>
      runWithPendingWork(fn),
    ),
  );
};

export const requestScopedHandler =
  <T>(handler: (request: Request) => Promise<T>) =>
  // An in-process call has no connection, so it records the client IP "direct".
  (request: Request, clientIp = "direct"): Promise<T> =>
    runWithRequestScopes(request, clientIp, () => handler(request));
