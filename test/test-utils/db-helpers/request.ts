/** Post a signed-in form and hand the resulting DB state to the caller once
 *  the request redirects (a non-redirect response means the submission was
 *  rejected, so it throws with the caller's error context). Shared by every
 *  admin create/update/delete test helper below. */
import { handleRequest } from "#routes";
import type { TestFormValues } from "#test-utils/form-values.ts";
import { mockFormRequest, mockMultipartRequest } from "#test-utils/request.ts";
import { getTestSession } from "#test-utils/session.ts";

async function doAuthenticatedRequest<T>(
  path: string,
  formData: TestFormValues,
  buildRequest: (path: string, data: TestFormValues, cookie: string) => Request,
  onSuccess: () => Promise<T>,
  errorContext: string,
): Promise<T> {
  const session = await getTestSession();
  const response = await handleRequest(
    buildRequest(
      path,
      { ...formData, csrfToken: session.csrfToken },
      session.cookie,
    ),
  );
  if (response.status !== 303) {
    throw new Error(`Failed to ${errorContext}: ${response.status}`);
  }
  return onSuccess();
}

/** The two helpers below, spelled out once: sign in, post the caller's form
 * data, and return whatever the caller's success read produced. */
type AuthenticatedFormRequest = <T>(
  path: string,
  formData: TestFormValues,
  onSuccess: () => Promise<T>,
  errorContext: string,
) => Promise<T>;

/** The shared post-and-read shape behind both senders below: sign in, post
 * the form the given builder packs, and read the DB state it left. */
const doAuthenticatedRequestWith =
  (
    buildRequest: (
      path: string,
      data: TestFormValues,
      cookie: string,
    ) => Request,
  ): AuthenticatedFormRequest =>
  (path, formData, onSuccess, errorContext) =>
    doAuthenticatedRequest(
      path,
      formData,
      buildRequest,
      onSuccess,
      errorContext,
    );

export const doAuthenticatedFormRequest: AuthenticatedFormRequest =
  doAuthenticatedRequestWith(mockFormRequest);

export const doAuthenticatedMultipartFormRequest: AuthenticatedFormRequest =
  doAuthenticatedRequestWith(mockMultipartRequest);

/** Build checkbox form fields ("1") for each truthy boolean flag. */
export const checkboxFlags = (
  flags: Record<string, boolean | undefined>,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(flags).flatMap(([key, enabled]) =>
      enabled ? [[key, "1"]] : [],
    ),
  );

/** Read the last record returned by a `getAll` loader (after a form create). */
export const lastRecordOf =
  <T>(readAll: () => Promise<T[]>): (() => Promise<T>) =>
  async () => {
    const all = await readAll();
    return all[all.length - 1]!;
  };

/** Confirm an admin record action (delete, deactivate, reactivate) by posting
 *  its name as `confirmIdentifier`. */
export const confirmNamedRecord = (
  path: string,
  name: string,
  errorContext: string,
): Promise<void> =>
  doAuthenticatedFormRequest(
    path,
    { confirmIdentifier: name },
    async () => {},
    errorContext,
  );

type RecordUpdates<T> = { [K in keyof T]?: T[K] | undefined };

/** Pack `text` keys as string form values and `flags` keys as checkbox fields
 *  ("1"), taking each defined override from `updates` and falling back to
 *  `existing`. */
const mergedFormFields = <T extends object>(
  existing: T,
  updates: RecordUpdates<T>,
  fields: {
    flags: readonly (keyof T & string)[];
    text: readonly (keyof T & string)[];
  },
): TestFormValues => ({
  ...Object.fromEntries(
    fields.text.map((key) => [key, String(updates[key] ?? existing[key])]),
  ),
  ...checkboxFlags(
    Object.fromEntries(
      fields.flags.map((key) => [key, Boolean(updates[key] ?? existing[key])]),
    ),
  ),
});

/** Build update and confirm-delete helpers for a form-backed admin record. */
export const createRecordFormActions = <
  TRecord extends { name: string },
  TUpdates extends RecordUpdates<TRecord> = RecordUpdates<TRecord>,
>(spec: {
  basePath: string;
  flags: readonly (keyof TRecord & string)[];
  label: string;
  load: (id: number) => Promise<TRecord | null>;
  text: readonly (keyof TRecord & string)[];
  wrap?: <R>(run: () => Promise<R>) => Promise<R>;
}): {
  remove: (id: number) => Promise<void>;
  update: (id: number, updates: TUpdates) => Promise<TRecord>;
} => {
  const run = spec.wrap ?? (<R>(fn: () => Promise<R>) => fn());
  const load = async (id: number): Promise<TRecord> =>
    (await spec.load(id)) as TRecord;
  return {
    remove: (id) =>
      run(async () =>
        confirmNamedRecord(
          `${spec.basePath}/${id}/delete`,
          (await load(id)).name,
          `delete ${spec.label}`,
        ),
      ),
    update: (id, updates) =>
      run(async () =>
        doAuthenticatedFormRequest(
          `${spec.basePath}/${id}/edit`,
          mergedFormFields(await load(id), updates, spec),
          () => load(id),
          `update ${spec.label}`,
        ),
      ),
  };
};
