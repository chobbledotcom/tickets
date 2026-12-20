/** The answer of each door for a command that wrote nothing. A record write
 *  and a custom command of the same record both answer through these. */

import { apiErrorResponse } from "#routes/api/cors.ts";
import { errorRedirect, notFoundResponse } from "#routes/response.ts";
import type { Missing, Refused } from "#shared/rest/record-contract.ts";

/** The answer of the JSON API. `singular` is the label of the record. */
export const apiFailureResponse = (
  singular: string,
  verdict: Refused | Missing,
  defaultStatus = 422,
): Response =>
  verdict.kind === "refused"
    ? apiErrorResponse(verdict.message, verdict.status ?? defaultStatus)
    : apiErrorResponse(`${singular} not found`, 404);

/** The answer of a page: the refusal as a notice on `path`, or the
 *  not-found page. */
export const pageFailureResponse = (
  verdict: Refused | Missing,
  path: string,
  defaultStatus = 422,
): Response | Promise<Response> =>
  verdict.kind === "refused"
    ? errorRedirect(
        path,
        verdict.message,
        undefined,
        verdict.status ?? defaultStatus,
      )
    : notFoundResponse();
