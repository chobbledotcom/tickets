// effects: pure
import { filterValues } from "@std/collections/filter-values";
import * as v from "valibot";
import {
  integerAtLeast,
  NonNegativeIntSchema,
  NonNegativeNumberSchema,
} from "#shared/validation/number.ts";
import { parseOrThrow } from "#shared/validation/parse.ts";
import { NullableStringSchema } from "#shared/validation/string.ts";
import { authorizationForOrNull } from "./authorization.ts";
import { UptimeKumaError } from "./error.ts";
import { UPTIME_KUMA_GROUP_NAME } from "./monitor-input.ts";

/**
 * Valibot schemas for Uptime Kuma monitor-list and response payloads.
 *
 * Kuma pushes groups and every monitor type together in one record keyed by
 * string id, where non-HTTP rows such as groups carry `timeout: 0`. Entry-level
 * validation reads only `id`, `name`, `parent`, and `type`, then validates the
 * full HTTP schema exclusively for `http` rows under the shared group.
 */

export type UptimeKumaMonitorInput = Record<string, unknown>;

const ActiveSchema = v.pipe(
  v.union([v.boolean(), v.literal(0), v.literal(1)]),
  v.transform((value) => value === true || value === 1),
);

/** Shared Chobble Tickets group row parsed from monitorList. */
export interface UptimeKumaGroup {
  id: number;
  type: "group";
}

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
  type: "http";
  upsideDown: boolean;
  url: string | null;
}

export type UptimeKumaListItem = UptimeKumaGroup | UptimeKumaMonitor;

const ENTRY_FIELDS = {
  id: integerAtLeast(1),
  name: NullableStringSchema,
  parent: v.nullable(integerAtLeast(1)),
  type: v.string(),
};

const RawEntryListSchema = v.record(v.string(), v.looseObject(ENTRY_FIELDS));

const RawMonitorSchema = v.object({
  ...ENTRY_FIELDS,
  accepted_statuscodes: v.array(v.string()),
  active: ActiveSchema,
  authMethod: NullableStringSchema,
  bearer_token: NullableStringSchema,
  conditions: v.array(v.unknown()),
  headers: NullableStringSchema,
  interval: integerAtLeast(1),
  method: v.string(),
  name: v.string(),
  timeout: NonNegativeNumberSchema,
  type: v.literal("http"),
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

const HttpMonitorListSchema = v.record(v.string(), MonitorSchema);

/** Whether a monitor-list row is one of the shared managed groups. */
const isSharedGroup = (entry: { name: string | null; type: string }): boolean =>
  entry.type === "group" && entry.name === UPTIME_KUMA_GROUP_NAME;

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

/** Parse shared group rows and fully validate their HTTP child monitors. */
export const parseMonitorList = (value: unknown): UptimeKumaListItem[] => {
  const rawEntries = parseKumaResponse(
    "monitorList",
    RawEntryListSchema,
    value,
  );
  const groups: UptimeKumaGroup[] = Object.values(rawEntries).flatMap(
    (entry) => (isSharedGroup(entry) ? [{ id: entry.id, type: "group" }] : []),
  );
  const groupIds = new Set(groups.map((group) => group.id));
  const managed = filterValues(
    rawEntries,
    (entry) =>
      entry.type === "http" &&
      entry.parent !== null &&
      groupIds.has(entry.parent),
  );
  const monitors = Object.values(
    parseKumaResponse("monitorList", HttpMonitorListSchema, managed),
  );
  return [...groups, ...monitors];
};

export const requireOk = (label: string, value: unknown): void => {
  const response = parseKumaResponse(label, BasicResponseSchema, value);
  if (!response.ok) throw new Error(response.msg);
};
