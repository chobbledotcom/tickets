import { ErrorCode, logError } from "#shared/logger/index.ts";
import { UptimeKumaError } from "./error.ts";

const describeFailure = (error: UptimeKumaError | undefined): string => {
  if (error === undefined) return "error";
  return error.detail === undefined
    ? error.kind
    : `${error.kind} (${error.detail})`;
};

/** Report an Uptime Kuma failure without raw payloads or secrets. */
export const reportKumaFailure = (stage: string, error: unknown): void => {
  const safe = error instanceof UptimeKumaError ? error : undefined;
  logError({
    code: ErrorCode.UPTIME_KUMA,
    detail: `${stage}: ${describeFailure(safe)}`,
    error: safe,
  });
};
