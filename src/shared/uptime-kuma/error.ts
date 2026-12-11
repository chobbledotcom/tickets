// effects: pure
export type UptimeKumaErrorKind =
  | "connection_closed"
  | "connection_failed"
  | "connection_timeout"
  | "incorrect_credentials"
  | "invalid_response"
  | "monitor_list_timeout"
  | "request_timeout"
  | "two_factor"
  | "unsupported_version"
  | "version_timeout";

export class UptimeKumaError extends Error {
  constructor(
    readonly kind: UptimeKumaErrorKind,
    readonly detail?: string,
  ) {
    super(kind);
  }
}

/** Describe the broad runtime kind of a value without its contents. */
export const inputShape = (value: unknown): string => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? "integer" : "non-integer";
  }
  return typeof value;
};

/** Format an Uptime Kuma failure for logs without payload or secret text. */
export const formatKumaFailure = (error: unknown): string => {
  if (!(error instanceof UptimeKumaError)) return "error";
  return error.detail === undefined
    ? error.kind
    : `${error.kind} (${error.detail})`;
};
