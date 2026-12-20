/**
 * Standardized response helpers for admin action outcomes.
 * Wraps redirect with a consistent API.
 */

import { redirect } from "#routes/response.ts";

/** Options for ok/fail response helpers */
export type ActionOutcomeOpts = {
  status?: number;
  /** Form ID for flash message targeting */
  formId?: string;
  /** Additional cookie to set on the response */
  cookie?: string;
  /** Optional result payload stored in flash cookie */
  result?: string;
};

const makeOutcome =
  (succeeded: boolean) =>
  (path: string, message: string, opts?: ActionOutcomeOpts): Response =>
    redirect(path, message, succeeded, opts);

/** Redirect with a success message */
export const ok = makeOutcome(true);

/** Show the error in the refusal response. */
export const fail = makeOutcome(false);
