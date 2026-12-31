/**
 * Run inside one request context, the way the entry pipeline does. The test
 * fixture for anything that reads request state: locale, client IP, request
 * id, trace, iframe mode.
 */

import { type Flash, setFlashContext } from "#shared/flash/context.ts";
import { runWithPendingWork } from "#shared/pending-work.ts";
import { runWithRequestContext } from "#shared/request/context.ts";
import type { PromiseTask } from "#shared/request/scoped.ts";

const requestFor = (options: {
  formId?: string;
  iframe?: boolean;
}): Request => {
  const url = new URL("https://example.com/test");
  if (options.iframe) url.searchParams.set("iframe", "true");
  if (options.formId) url.searchParams.set("form", options.formId);
  return new Request(url);
};

/** Run `fn` inside one request context with the given facts. `fn` may be sync
 * or async; the fixture answers what `fn` answers, awaited once. */
export const withRequestContext = <T>(
  fn: () => T | Promise<T>,
  options: {
    clientIp?: string;
    flash?: Flash;
    formId?: string;
    iframe?: boolean;
    locale?: string;
  } = {},
): Promise<T> => {
  const task: PromiseTask<T> = async () => {
    if (options.flash) setFlashContext(options.flash);
    return await fn();
  };
  return runWithRequestContext(
    requestFor(options),
    {
      clientIp: options.clientIp ?? "203.0.113.7",
      locale: options.locale ?? "en",
    },
    () => runWithPendingWork(task),
  );
};
