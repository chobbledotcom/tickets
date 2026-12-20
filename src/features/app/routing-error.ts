import { DatabaseBusyError } from "#db/busy-error.ts";
import {
  classifyDatabaseError,
  databaseErrorFingerprint,
  isDatabaseError,
} from "#db/errors.ts";
import { PaymentReadError } from "#payment/provider-read.ts";
import { PaymentReconciliationError } from "#payment/reconciliation-error.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { isJsonApiPath } from "#routes/content-type-rules.ts";
import { InvalidFormDataError } from "#routes/csrf.ts";
import { applySecurityHeaders } from "#routes/middleware.ts";
import {
  databaseBusyResponse,
  loginRedirect,
  plainResponse,
  temporaryErrorResponse,
} from "#routes/response.ts";
import { clearSessionCookie } from "#shared/cookies.ts";
import { ErrorCode, formatRequestError, logError } from "#shared/logger.ts";
import { redactPath } from "#shared/redact-path.ts";
import { SessionKeyError } from "#shared/session-private-key.ts";
import { StorageDownloadError } from "#shared/storage/download-error.ts";
import { getRethrowErrors } from "#shared/test-overrides.ts";

const routingErrorStatus = (error: unknown): 500 | 502 | 503 => {
  if (error instanceof StorageDownloadError) return 502;
  if (
    error instanceof PaymentReadError ||
    error instanceof PaymentReconciliationError ||
    isDatabaseError(error)
  )
    return 503;
  return 500;
};

export const handleRoutingError = async (
  error: unknown,
  method: string,
  path: string,
): Promise<Response> => {
  if (error instanceof InvalidFormDataError) {
    return applySecurityHeaders(plainResponse(error.message, 400), path);
  }
  if (error instanceof DatabaseBusyError) {
    logError({
      code: ErrorCode.DB_BUSY,
      detail: formatRequestError(method, path, error),
      error,
    });
    return await databaseBusyResponse(method);
  }

  const kind = classifyDatabaseError(error);
  const code = isDatabaseError(error)
    ? ErrorCode.DB_CONNECTION
    : ErrorCode.CDN_REQUEST;
  logError({
    code,
    detail: formatRequestError(method, path, error),
    error,
    // A transport failure's message names the connection's IP, port, and
    // database host, so the report must group by kind and route instead.
    fingerprint: databaseErrorFingerprint(kind, code, method, redactPath(path)),
  });
  if (
    getRethrowErrors() &&
    !(error instanceof SessionKeyError) &&
    !Deno.env.get("TEST_EXPECT_ERROR")
  ) {
    throw error;
  }
  if (error instanceof SessionKeyError) {
    return loginRedirect("/admin", clearSessionCookie());
  }
  const status = routingErrorStatus(error);
  if (isJsonApiPath(path)) {
    return apiErrorResponse("Request failed", status);
  }
  const response = await temporaryErrorResponse(
    status === 503 ? method : "POST",
  );
  if (status === 503) return response;
  response.headers.delete("retry-after");
  return new Response(response.body, { headers: response.headers, status });
};
