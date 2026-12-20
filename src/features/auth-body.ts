/**
 * CSRF validation and request body parsing for authenticated routes.
 */

import { apiErrorResponse } from "#routes/api/cors.ts";
import type { JsonBodyReader } from "#routes/api/json-body.ts";
import type { AuthPolicy, RequestAuth } from "#routes/auth.ts";
import { type AuthChannel, authFailure } from "#routes/auth-failures.ts";
import { lowerContentType } from "#routes/content-type-rules.ts";
import { formDataToParams, parseFormData } from "#routes/csrf.ts";
import { readJsonBody } from "#routes/read-json-body.ts";
import { plainResponse } from "#routes/response.ts";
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

  if (contentType !== "application/json") {
    if (bodyRequired) {
      return apiErrorResponse("Invalid Content-Type", 415);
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
  sessionToken: string,
  policy: AuthPolicy,
): Promise<Response | null> => {
  const maxAge = policy.csrfMaxAge;
  if (await verifySignedCsrfToken(token, { maxAge, sessionToken })) return null;
  const channel = channelFor(policy.body);
  if (channel === "json") {
    logError({ code: ErrorCode.AUTH_CSRF_MISMATCH, detail: "JSON API" });
  }
  return authFailure(channel, "invalid-csrf");
};

const parseMultipart = async (
  request: Request,
  sessionToken: string,
  policy: AuthPolicy,
): Promise<FormData | Response> => {
  const fd = await request.formData().catch(() => null);
  if (!fd) return plainResponse("Invalid form data", 400);
  const err = await verifyCsrf(
    String(fd.get("csrfToken") ?? "").trim(),
    sessionToken,
    policy,
  );
  if (err) return err;
  setSavedFormData(formDataToParams(fd));
  return fd;
};

/**
 * Validate CSRF and parse the body for the given mode.
 * Safe-method JSON requests and API-key JSON requests skip CSRF checks.
 * Form and multipart submissions always check CSRF.
 */
export const parseCsrfBody = async (
  request: Request,
  policy: AuthPolicy,
  { authKind, session }: RequestAuth,
): Promise<FormParams | FormData | Record<string, unknown> | Response> => {
  if (policy.body === "json") {
    if (authKind === "cookie" && !isSafeMethod(request)) {
      const err = await verifyCsrf(
        request.headers.get("x-csrf-token") ?? "",
        session.token,
        policy,
      );
      if (err) return err;
    }
    return parseJsonBody(request);
  }
  if (policy.body === "form") {
    const form = await parseFormData(request);
    const err = await verifyCsrf(
      form.getString("csrfToken"),
      session.token,
      policy,
    );
    if (err) return err;
    setSavedFormData(form);
    return form;
  }
  return parseMultipart(request, session.token, policy);
};
