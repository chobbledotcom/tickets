import type { AuthSession } from "#features/auth/index.ts";
import type { ErrorPageFn } from "#features/settings/helpers.ts";
import { FormParams } from "#shared/forms/data.ts";
import { requireValue } from "#shared/required-value.ts";
import type { ResponseHandler } from "#shared/response/steps.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import type { MockOf } from "#test-utils/mock-fn.ts";
import { mockFn } from "./mock-fn.ts";

/** Build FormParams from a plain record of form fields. */
export const formFrom = (data: Record<string, string>): FormParams =>
  new FormParams(new URLSearchParams(data));

/** A null AuthSession for handlers that never read the session. */
export const nullSession: AuthSession = null as never;

/** The most recent activity-log message. */
export const lastLogMessage = async (): Promise<string> => {
  const logs = await getAllActivityLog(10);
  return requireValue(logs[0], "Expected an activity log entry").message;
};

/** A fresh spy ErrorPageFn that renders `error: <msg>` as a bad request. */
export const makeMockErrorPage = (): MockOf<ErrorPageFn> =>
  mockFn(
    (error: string, _formId?: string) =>
      new Response(`error: ${error}`, { status: 400 }),
  );

/** Invoke a settings handler with form `data` + `errorPage` and a null session. */
export const runHandler = (
  handler: ResponseHandler<
    [form: FormParams, errorPage: ErrorPageFn, session: AuthSession]
  >,
  data: Record<string, string>,
  errorPage: ErrorPageFn,
): Promise<Response> =>
  Promise.resolve(handler(formFrom(data), errorPage, nullSession));
