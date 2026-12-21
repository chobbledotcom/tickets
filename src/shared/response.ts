/**
 * Standardized response helpers for admin action outcomes.
 * Wraps redirect with a consistent API.
 */

import { type RedirectOpts, redirect } from "#routes/response.ts";

const makeOutcome =
  (succeeded: boolean) =>
  (path: string, message: string, opts?: RedirectOpts): Response =>
    redirect(path, message, succeeded, opts);

/** Redirect with a success message */
export const ok = makeOutcome(true);

/** Show the error in the refusal response. */
export const fail = makeOutcome(false);
