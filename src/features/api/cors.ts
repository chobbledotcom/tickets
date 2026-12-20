import {
  jsonResponse,
  methodNotAllowed,
  withHeaders,
} from "#routes/response.ts";

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-headers": "content-type",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-origin": "*",
  "access-control-max-age": "86400",
};

/** A public API client can read the methods for this address. */
export const apiMethodNotAllowed = (methods: readonly string[]): Response =>
  withHeaders(methodNotAllowed(methods), {
    ...CORS_HEADERS,
    "access-control-expose-headers": "Allow",
  });

/** JSON response with CORS headers */
export const apiResponse = (data: unknown, status = 200): Response =>
  withHeaders(jsonResponse(data, status), CORS_HEADERS);

/** Both the public and admin APIs use the same error envelope. */
const jsonError =
  (respond: (data: unknown, status?: number) => Response, fallback: number) =>
  (message: string, status = fallback): Response =>
    respond({ error: message }, status);

/** JSON `{ error: message }` response with CORS headers */
export const apiError = jsonError(apiResponse, 422);

/** JSON `{ error: message }` response for API endpoints (no CORS headers).
 * Lives here rather than in the CRUD API module. Lightweight edge routes (for
 * example the SMS webhook) then build error envelopes without evaluating the
 * admin CRUD/auth import graph. */
export const apiErrorResponse = jsonError(jsonResponse, 400);

/** CORS preflight response */
export const handleOptions = (): Response =>
  new Response(null, { headers: CORS_HEADERS, status: 204 });
