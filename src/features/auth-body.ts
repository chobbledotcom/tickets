/**
 * CSRF validation and request body parsing for authenticated routes.
 */

import { apiErrorResponse } from "#routes/api/cors.ts";
import type { JsonBodyReader } from "#routes/api/json-body.ts";
import { type AuthChannel, authFailure } from "#routes/auth-failures.ts";
import { lowerContentType } from "#routes/content-type-rules.ts";
import { parseFormData } from "#routes/csrf.ts";
import { readJsonBody } from "#routes/read-json-body.ts";
import { verifySignedCsrfToken } from "#shared/csrf.ts";
import type { FormParams } from "#shared/form-data.ts";
import { setSavedFormData } from "#shared/forms/saved-data.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { isRecord } from "#types";

/** Body parsing mode for authenticated requests. */
export type BodyMode = "form" | "multipart" | "json";

/** Maps a body mode to its parsed body type. */
export type ParsedBody<T extends BodyMode> = T extends "form"
  ? FormParams
  : T extends "multipart"
    ? FormData
    : Record<string, unknown>;

/** Map a body mode to its auth failure channel. */
export const channelFor = (mode: BodyMode): AuthChannel =>
  mode === "json" ? "json" : "html";

/** Safe read-only HTTP methods that carry no body and need no CSRF check. */
const isSafeMethod = (request: Request): boolean =>
  request.method === "GET" || request.method === "HEAD";

/** Parse a JSON body, returning an empty object for non-JSON GET or HEAD. */
const parseJsonBody: JsonBodyReader = async (request) => {
  const contentType = lowerContentType(request);
  const bodyRequired = !isSafeMethod(request);

  if (!contentType.includes("application/json")) {
    if (bodyRequired) {
      return apiErrorResponse("Invalid request body");
    }
    return {};
  }
  const body = await readJsonBody(request);
  if (!body.ok) {
    logError({
      code: ErrorCode.VALIDATION_FORM,
      detail: "Malformed JSON body",
    });
    return apiErrorResponse("Invalid request body");
  }
  const parsed = body.value;
  if (!isRecord(parsed)) {
    return apiErrorResponse("Invalid request body");
  }
  return parsed;
};

/** Verify a CSRF token and return a failure response or null. */
const verifyCsrf = async (
  token: string,
  channel: AuthChannel,
  maxAge?: number,
): Promise<Response | null> => {
  if (await verifySignedCsrfToken(token, maxAge)) return null;
  if (channel === "json") {
    logError({ code: ErrorCode.AUTH_CSRF_MISMATCH, detail: "JSON API" });
  }
  return authFailure(channel, "invalid-csrf");
};

const verifyJsonCsrf = (
  request: Request,
  skipCsrf: boolean,
  maxAge?: number,
): Promise<Response | null> =>
  skipCsrf || isSafeMethod(request)
    ? Promise.resolve(null)
    : verifyCsrf(request.headers.get("x-csrf-token") ?? "", "json", maxAge);

/**
 * Validate CSRF and parse the body for the given mode.
 * Safe-method JSON requests and API-key JSON requests skip CSRF checks.
 * Form and multipart submissions always check CSRF.
 */
export const parseCsrfBody = async (
  request: Request,
  mode: BodyMode,
  skipCsrf: boolean,
  maxAge: number | undefined,
  afterCsrf: () => Response | Promise<Response> | null,
): Promise<FormParams | FormData | Record<string, unknown> | Response> => {
  if (mode === "json") {
    const err = await verifyJsonCsrf(request, skipCsrf, maxAge);
    return err ?? (await afterCsrf()) ?? parseJsonBody(request);
  }
  const channel = channelFor(mode);
  if (mode === "form") {
    const form = await parseFormData(request);
    // Keep the submitted values so a validation redirect can refill the form.
    setSavedFormData(form);
    const err = await verifyCsrf(form.getString("csrfToken"), channel, maxAge);
    return err ?? (await afterCsrf()) ?? form;
  }
  const fd = await request.formData();
  const err = await verifyCsrf(
    String(fd.get("csrfToken") ?? "").trim(),
    channel,
    maxAge,
  );
  return err ?? (await afterCsrf()) ?? fd;
};
