/**
 * Action handlers and data loading utilities for admin routes
 */

import * as v from "valibot";
import { logActivity } from "#db/activity-log.ts";
import { attendeeLinksPart } from "#db/attendees/queries.ts";
import { namesByIdsPart } from "#db/record-table.ts";
import type { IdFilter } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { type AuthPolicy, withAuth } from "#features/auth/index.ts";
import {
  downloadResponse,
  encodeBody,
  errorRedirect,
  redirect,
} from "#features/http/response.ts";
import { adminDestinationAt } from "#shared/admin-surface/index.ts";
import { errorMessage } from "#shared/error-message.ts";
import type { FormParams } from "#shared/forms/data.ts";
import { IsoMonthSchema } from "#shared/validation/date.ts";
import { IsoDateSchema } from "#shared/validation/date-string.ts";
import { paramOr, readSearchParams } from "#shared/validation/params.ts";

/** Read one query parameter. Keep it only when it reads as a real date.
 *  Anything else is treated as absent, so a typed URL cannot filter by junk. */
const dateQuery = (
  key: string,
  schema: v.GenericSchema<string, string>,
): ((request: Request) => string | null) => {
  const querySchema = v.object({ [key]: paramOr(schema, null) });
  return (request) => readSearchParams(request, querySchema)[key] ?? null;
};

/** Extract and validate ?date= query parameter. Returns null if absent or invalid. */
export const getDateFilter = dateQuery("date", IsoDateSchema);

/** Extract and validate `?cal=` month (`YYYY-MM`), or return null. */
export const getMonthFilter = dateQuery("cal", IsoMonthSchema);

/** Build a CSV file download response */
export const csvResponse = (csv: string, filename: string): Response =>
  downloadResponse(encodeBody(csv), filename, "text/csv; charset=utf-8");

/** The activity log and ledger link only to records that still exist. */
export const attendeeAndListingParts = (
  attendeeIds: IdFilter,
  listingIds: IdFilter,
) => ({
  attendees: attendeeLinksPart(attendeeIds),
  listings: namesByIdsPart(tables.listings, listingIds),
});

/** Error mapping: convert an Error into a redirect response */
export type ErrorMapper = (error: Error) => Response;

/** A value that is either a ready `string`, or a `(form, output)` function
 * that computes one from the request and execution output. `Result` is what
 * the function returns — a bare/awaitable string for a required value, or
 * `string | undefined` when the value is optional. */
type FormValue<Result, TOutput = void> =
  | string
  | ((form: FormParams, output: TOutput) => Result);

type FormString<TOutput = void> = FormValue<string | Promise<string>, TOutput>;

type FormOptionalString<TOutput = void> = FormValue<
  string | undefined,
  TOutput
>;

/** Configuration for createActionHandler */
export type ActionHandlerConfig<TResult = void> = {
  /** The route this handler serves. Its declaration gives the policy its
   * roles, so the audience is never written here a second time. */
  pattern: string;
  /** CSRF body mode: "form" (default) or "multipart" */
  bodyMode?: "form" | "multipart";
  /** Executor: receives parsed form, returns an optional result */
  execute: (form: FormParams) => Promise<TResult>;
  /** Optional listing/resource id for activity logging context */
  listingId?: number | ((form: FormParams) => number | undefined);
  /** Message used for both flash and activity log */
  message: FormString<TResult>;
  /** Redirect URL on success */
  successRedirect: string | ((form: FormParams) => string);
  /** Optional custom error mapping (falls back to errorRedirect with message) */
  onError?: ErrorMapper;
  /** Set-Cookie for the success redirect, built fresh on every request. */
  cookie?: () => string;
  /** Secret to redact from the activity log (for example, an API key shown in
   * the flash but not logged) */
  redactedSecret?: FormOptionalString<TResult>;
};

/** Run the configured action and turn only its failure into the route's error
 * response. Later message and activity-log failures still propagate. */
const executeActionOrError = async <TResult>(
  execute: ActionHandlerConfig<TResult>["execute"],
  onError: ErrorMapper | undefined,
  form: FormParams,
  redirectUrl: string,
): Promise<
  { ok: true; value: TResult } | { ok: false; response: Response }
> => {
  try {
    return { ok: true, value: await execute(form) };
  } catch (caught) {
    const error =
      caught instanceof Error ? caught : new Error(errorMessage(caught));
    return {
      ok: false,
      response: onError
        ? onError(error)
        : errorRedirect(redirectUrl, error.message),
    };
  }
};

/**
 * Composable factory for POST action handlers.
 * Encapsulates the common lifecycle: auth + CSRF, execute, log activity, redirect.
 */
export const createActionHandler = <TResult = void>(
  config: ActionHandlerConfig<TResult>,
): ((request: Request) => Promise<Response>) => {
  const route = adminDestinationAt(config.pattern);
  const policy: AuthPolicy<"form" | "multipart"> = {
    body: config.bodyMode ?? "form",
    roles: route.audience,
  };

  const resolveListingId = (form: FormParams): number | undefined => {
    if (config.listingId === undefined) return;
    return typeof config.listingId === "function"
      ? config.listingId(form)
      : config.listingId;
  };

  // A field on the config is either a ready value or a function of the form
  // and execution output (possibly async). Resolving one calls it when it is
  // a function, otherwise uses it as-is.
  type ResolvableFn<T, TOutput> = (
    form: FormParams,
    output: TOutput,
  ) => T | Promise<T>;

  const resolveValue = async <T, TOutput>(
    value: T | ResolvableFn<T, TOutput>,
    form: FormParams,
    output: TOutput,
  ): Promise<T> =>
    typeof value === "function"
      ? await (value as ResolvableFn<T, TOutput>)(form, output)
      : value;

  return (request: Request) => {
    // Evaluate the cookie thunk per request so domain-dependent state (for
    // example the __Host- prefix) is resolved at request time, not module
    // load time.
    const successOpts = config.cookie ? { cookie: config.cookie() } : undefined;
    return withAuth(request, policy, async (_session, body) => {
      const form = body as FormParams;
      // The success redirect depends only on the form, never on what execute
      // did. Resolve it once and reuse it on both the error and success paths.
      const redirectUrl = await resolveValue(
        config.successRedirect,
        form,
        undefined,
      );
      const outcome = await executeActionOrError(
        config.execute,
        config.onError,
        form,
        redirectUrl,
      );
      if (!outcome.ok) return outcome.response;

      const msg = await resolveValue(config.message, form, outcome.value);
      // A blank string or an absent value both mean "no secret to redact".
      const secret = config.redactedSecret
        ? await resolveValue(config.redactedSecret, form, outcome.value)
        : undefined;
      const logMsg = secret ? msg.replaceAll(secret, "***") : msg;
      await logActivity(logMsg, resolveListingId(form));

      return redirect(redirectUrl, msg, true, successOpts);
    });
  };
};
