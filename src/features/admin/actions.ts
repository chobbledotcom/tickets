/**
 * Action handlers and data loading utilities for admin routes
 */

import { logActivity } from "#db/activity-log.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import {
  getAttendeeKindsByIds,
  getAttendeeNamesByIds,
} from "#db/attendees/queries.ts";
import { getListingWithAttendeesRaw } from "#db/listings/attendees.ts";
import { listingNamesByIds } from "#db/listings/records.ts";
import type { AuthSession } from "#routes/auth.ts";
import {
  downloadResponse,
  encodeBody,
  errorRedirect,
  notFoundResponse,
  redirect,
} from "#routes/response.ts";
import { gatedPostAt, pageGuardRun } from "#routes/route-gates.ts";
import type { AttendeeLinkRefs } from "#shared/attendee-links.ts";
import { errorMessage } from "#shared/error-message.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { isIsoMonth } from "#shared/validation/date.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import type { Attendee, ListingWithCount } from "#types";

/** Read one query parameter. Keep it only when it reads as a real date.
 *  Anything else is treated as absent, so a typed URL cannot filter by junk. */
const dateQuery =
  (
    key: string,
    isValid: (value: string) => boolean,
  ): ((request: Request) => string | null) =>
  (request) => {
    const value = new URL(request.url).searchParams.get(key);
    return value && isValid(value) ? value : null;
  };

/** Extract and validate ?date= query parameter. Returns null if absent or invalid. */
export const getDateFilter = dateQuery("date", isIsoDate);

/** Extract and validate `?cal=` month (`YYYY-MM`), or return null. */
export const getMonthFilter = dateQuery("cal", isIsoMonth);

/** Build a CSV file download response */
export const csvResponse = (csv: string, filename: string): Response =>
  downloadResponse(encodeBody(csv), filename, "text/csv; charset=utf-8");

/**
 * Bounded attendee id-to-name-and-kind lookup for link labels (activity log,
 * ledger). The current request's private key is unwrapped only when at least
 * one attendee is actually referenced, so a system-only page never forces a key
 * derivation. A deleted attendee's id has no entry — it renders as plain text,
 * no link.
 */
export const loadAttendeeLinkRefs = async (
  attendeeIds: number[],
): Promise<AttendeeLinkRefs> => {
  if (attendeeIds.length === 0) {
    return { kinds: new Map(), names: new Map() };
  }
  const key = await requireRequestPrivateKey();
  const [names, kinds] = await Promise.all([
    getAttendeeNamesByIds(attendeeIds, key),
    getAttendeeKindsByIds(attendeeIds),
  ]);
  return { kinds, names };
};

/** The attendee and listing names one page shows for the ids it references —
 *  the two lookups the activity log and the ledger both link from. */
export const loadAttendeeAndListingRefs = async (
  attendeeIds: number[],
  listingIds: number[],
): Promise<{
  attendees: AttendeeLinkRefs;
  listings: Map<number, string>;
}> => {
  const [attendees, listings] = await Promise.all([
    loadAttendeeLinkRefs(attendeeIds),
    listingNamesByIds(listingIds),
  ]);
  return { attendees, listings };
};

/** Handler that receives a decrypted listing with its attendees */
export type ListingAttendeesHandler = ResponseHandler<
  [listing: ListingWithCount, attendees: Attendee[], session: AuthSession]
>;

/**
 * Load listing with decrypted attendees, returning 404 if not found.
 */
export const withDecryptedAttendees = async (
  session: AuthSession,
  listingId: number,
  handler: ListingAttendeesHandler,
): Promise<Response> => {
  const pk = await requireRequestPrivateKey();
  const result = await getListingWithAttendeesRaw(listingId);
  if (!result) return notFoundResponse();
  const attendees = await decryptAttendees(result.attendeesRaw, pk);
  return handler(result.listing, attendees, session);
};

/** Require auth then load listing with decrypted attendees. The gate comes
 * from the route the handler serves, so the audience is written once, in the
 * admin surface. */
export const withListingAttendeesAuth = (
  pattern: string,
  request: Request,
  listingId: number,
  handler: ListingAttendeesHandler,
): Promise<Response> =>
  pageGuardRun(pattern, request, (session) =>
    withDecryptedAttendees(session, listingId, handler),
  );

/** Curried: require auth then load listing with decrypted attendees */
export const listingAttendeesLoader =
  (pattern: string, request: Request, listingId: number) =>
  (handler: ListingAttendeesHandler): Promise<Response> =>
    withListingAttendeesAuth(pattern, request, listingId, handler);

/** Error mapping: convert an Error into a redirect response */
export type ErrorMapper = (error: Error) => Response;

/** A value that is either a ready `string`, or a `(session, form, output)`
 * function that computes one from the request and execution output. `Result`
 * is what the function returns — a bare/awaitable string for a required value,
 * or `string | undefined` when the value is optional. */
type SessionFormValue<Result, TOutput> =
  | string
  | ((session: AuthSession, form: FormParams, output: TOutput) => Result);

export type ActionHandlerConfig<TResult = void> = {
  pattern: string;
  execute: (session: AuthSession, form: FormParams) => Promise<TResult>;
  /** Optional listing/resource id for activity logging context */
  listingId?: number | ((form: FormParams) => number | undefined);
  /** Message used for both flash and activity log */
  message: SessionFormValue<string | Promise<string>, TResult>;
  successRedirect: string;
  /** Optional custom error mapping (falls back to errorRedirect with message) */
  onError?: ErrorMapper;
  /** Set-Cookie for the success redirect, built fresh on every request. */
  cookie?: () => string;
  /** Secret to redact from the activity log (for example, an API key shown in
   * the flash but not logged) */
  redactedSecret?: SessionFormValue<string | undefined, TResult>;
};

/** Run the configured action and turn only its failure into the route's error
 * response. Later message and activity-log failures still propagate. */
const executeActionOrError = async <TResult>(
  { execute, onError, successRedirect }: ActionHandlerConfig<TResult>,
  session: AuthSession,
  form: FormParams,
): Promise<
  { ok: true; value: TResult } | { ok: false; response: Response }
> => {
  try {
    return { ok: true, value: await execute(session, form) };
  } catch (caught) {
    const error =
      caught instanceof Error ? caught : new Error(errorMessage(caught));
    return {
      ok: false,
      response: onError
        ? onError(error)
        : errorRedirect(successRedirect, error.message),
    };
  }
};

/**
 * Composable factory for POST action handlers.
 * Encapsulates the common lifecycle: auth + CSRF, execute, log activity, redirect.
 */
export const createActionHandler = <TResult = void>(
  config: ActionHandlerConfig<TResult>,
): ((request: Request) => Promise<Response>) =>
  gatedPostAt(config.pattern)(async (session, form) => {
    const outcome = await executeActionOrError(config, session, form);
    if (!outcome.ok) return outcome.response;

    const resolve = <T>(value: SessionFormValue<T, TResult>) =>
      typeof value === "function" ? value(session, form, outcome.value) : value;
    const message = await resolve(config.message);
    const secret = config.redactedSecret && resolve(config.redactedSecret);
    const listingId =
      typeof config.listingId === "function"
        ? config.listingId(form)
        : config.listingId;
    await logActivity(
      secret ? message.replaceAll(secret, "***") : message,
      listingId,
    );
    const options = config.cookie ? { cookie: config.cookie() } : undefined;
    return redirect(config.successRedirect, message, true, options);
  });
