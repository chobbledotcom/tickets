import { errorMessage } from "#shared/error-message.ts";
import { ErrorCode, logError } from "#shared/logger/index.ts";

export const reportMaintenanceFailure = (
  detail: string,
  error: unknown,
): void => {
  logError({
    code: ErrorCode.CDN_REQUEST,
    detail: `${detail}: ${errorMessage(error)}`,
    error,
  });
};
