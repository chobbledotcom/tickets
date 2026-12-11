// effects: pure
import * as v from "valibot";
import {
  integerAtLeast,
  NonNegativeIntSchema,
} from "#shared/validation/number.ts";
import { parseOrThrow } from "#shared/validation/parse.ts";
import { NullableStringSchema } from "#shared/validation/string.ts";
import { authorizationForOrNull } from "./authorization.ts";
import { UptimeKumaError } from "./error.ts";

/**
 * Valibot schemas for the Uptime Kuma monitor-list and response payloads.
 *
 * Kuma pushes monitors as a record keyed by string id, with snake_case
 * fields. The transform converts them to the camelCase
 * {@link UptimeKumaMonitor} shape, including the effective Authorization
 * header derived from the custom headers and built-in bearer token.
 */

export type UptimeKumaMonitorInput = Record<string, unknown>;

const ActiveSchema = v.pipe(
  v.union([v.boolean(), v.literal(0), v.literal(1)]),
  v.transform((value) => value === true || value === 1),
);

export interface UptimeKumaMonitor {
  acceptedStatusCodes: string[];
  active: boolean;
  authorization: string | null;
  conditions: unknown[];
  id: number;
  interval: number;
  method: string;
  name: string;
  parent: number | null;
  timeout: number;
  type: string;
  upsideDown: boolean;
  url: string | null;
}

const RawMonitorSchema = v.object({
  accepted_statuscodes: v.array(v.string()),
  active: ActiveSchema,
  authMethod: NullableStringSchema,
  bearer_token: NullableStringSchema,
  conditions: v.array(v.unknown()),
  headers: NullableStringSchema,
  id: integerAtLeast(1),
  interval: integerAtLeast(1),
  method: v.string(),
  name: v.string(),
  parent: v.nullable(integerAtLeast(1)),
  timeout: integerAtLeast(1),
  type: v.string(),
  upsideDown: ActiveSchema,
  url: NullableStringSchema,
});

const MonitorSchema = v.pipe(
  RawMonitorSchema,
  v.transform(
    ({
      accepted_statuscodes,
      authMethod,
      bearer_token,
      headers,
      ...monitor
    }) => ({
      ...monitor,
      acceptedStatusCodes: accepted_statuscodes,
      authorization: authorizationForOrNull(headers, authMethod, bearer_token),
    }),
  ),
);

export const MonitorListSchema = v.record(v.string(), MonitorSchema);

const OkResponseSchema = v.object({ ok: v.literal(true) });
const FailedResponseSchema = v.object({
  msg: v.string(),
  ok: v.literal(false),
});
const BasicResponseSchema = v.union([OkResponseSchema, FailedResponseSchema]);

const PlainLoginFailureSchema = v.object({
  msg: v.string(),
  msgi18n: v.optional(v.literal(false)),
  ok: v.literal(false),
});
const IncorrectCredentialsSchema = v.object({
  msg: v.literal("authIncorrectCreds"),
  msgi18n: v.literal(true),
  ok: v.literal(false),
});

export const LoginResponseSchema = v.union([
  OkResponseSchema,
  IncorrectCredentialsSchema,
  PlainLoginFailureSchema,
  v.object({ tokenRequired: v.literal(true) }),
]);

export const AddResponseSchema = v.union([
  v.object({ monitorID: integerAtLeast(1), ok: v.literal(true) }),
  FailedResponseSchema,
]);

const MAX_LOGGED_ISSUES = 5;

const inputShape = (value: unknown): string => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? "integer" : "non-integer";
  }
  return typeof value;
};

const formatSegment = (label: string, key: unknown, index: number): string => {
  const text = String(key);
  return label === "monitorList" &&
    index === 0 &&
    !v.is(NonNegativeIntSchema, text)
    ? "<non-numeric>"
    : text;
};

const issuePath = (label: string, issue: v.BaseIssue<unknown>): string =>
  issue.path === undefined
    ? "<root>"
    : issue.path.map((part, i) => formatSegment(label, part.key, i)).join(".");

const describeIssues = (
  label: string,
  issues: readonly v.BaseIssue<unknown>[],
): string => {
  const shown = issues
    .flatMap((issue) => issue.issues ?? [issue])
    .slice(0, MAX_LOGGED_ISSUES);
  const format = (issue: v.BaseIssue<unknown>) =>
    `${issuePath(label, issue)}:${issue.type}(${inputShape(issue.input)})`;
  return `${label} ${shown.map(format).join(", ")}`;
};

export const parseKumaResponse = <TSchema extends v.GenericSchema>(
  label: string,
  schema: TSchema,
  value: unknown,
): v.InferOutput<TSchema> =>
  parseOrThrow(
    schema,
    value,
    (issues) =>
      new UptimeKumaError("invalid_response", describeIssues(label, issues)),
  );

export const requireOk = (label: string, value: unknown): void => {
  const response = parseKumaResponse(label, BasicResponseSchema, value);
  if (!response.ok) throw new Error(response.msg);
};
