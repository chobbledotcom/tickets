/** The answer of each door for a command that wrote nothing. A record write
 *  and a custom command of the same record both answer through these. */

import { apiErrorResponse } from "#routes/api/cors.ts";
import { errorRedirect, notFoundResponse } from "#routes/response.ts";
import {
  type RefusalWords,
  refusalVerdict,
} from "#shared/rest/record-command.ts";
import type { Missing, Refused } from "#shared/rest/record-contract.ts";

/** The answer of the JSON API. `singular` is the label of the record. */
export const apiFailureResponse = (
  singular: string,
  verdict: Refused | Missing,
): Response =>
  verdict.kind === "refused"
    ? apiErrorResponse(verdict.message, verdict.status)
    : apiErrorResponse(`${singular} not found`, 404);

/** Answer a JSON API command failure from its refusal table. */
export const apiRefusalResponse = <Failure extends string>(
  singular: string,
  refusals: RefusalWords<Failure>,
  code: Failure,
): Response => apiFailureResponse(singular, refusalVerdict(refusals, code));

/** The answer of a page: the refusal as a notice on `path`, or the
 *  not-found page. */
export const pageFailureResponse = (
  verdict: Refused | Missing,
  path: string,
): Response | Promise<Response> =>
  verdict.kind === "refused"
    ? errorRedirect(path, verdict.message)
    : notFoundResponse();

/** Answer an HTML page command failure from its refusal table. */
export const pageRefusalResponse = <Failure extends string>(
  refusals: RefusalWords<Failure>,
  code: Failure,
  path: string,
): Response | Promise<Response> =>
  pageFailureResponse(refusalVerdict(refusals, code), path);
