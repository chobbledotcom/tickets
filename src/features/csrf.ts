/**
 * Form parsing and CSRF utilities
 */

import { getSearchParam } from "#features/url.ts";
import {
  csrfInvalidFormMessage,
  signCsrfToken,
  verifySignedCsrfToken,
} from "#shared/csrf.ts";
import { type Flash, getFlash, setFlashFormId } from "#shared/flash-context.ts";
import { FormParams } from "#shared/form-data.ts";
import {
  clearSavedFormData,
  setSavedFormData,
} from "#shared/forms/saved-data.ts";
import type { ResponseHandler } from "#shared/response-steps.ts";

export { FormParams } from "#shared/form-data.ts";

/**
 * Parse form data from request
 */
export const parseFormData = async (request: Request): Promise<FormParams> => {
  const text = await request.text();
  return new FormParams(text);
};

/**
 * Extract text fields from FormData as FormParams (skips File entries).
 * Handles multi-value fields (for example, checkbox groups) via append.
 */
export const formDataToParams = (formData: FormData): FormParams => {
  const params = new FormParams();
  for (const [key, value] of formData.entries()) {
    if (typeof value === "string") params.append(key, value);
  }
  return params;
};

/** Parse a submitted form and pull out its CSRF token field in one step. */
export const parseFormWithCsrf = async (
  request: Request,
): Promise<{ form: FormParams; formCsrf: string }> => {
  const form = await parseFormData(request);
  return { form, formCsrf: form.getString("csrfToken") };
};

/**
 * Read a required uploaded file from a multipart form. Returns the file, or the
 * caller's error response when the field is missing or empty.
 */
export const requireUploadedFile = (
  formData: FormData,
  field: string,
  onMissing: () => Response,
): File | Response => {
  const file = formData.get(field);
  return file instanceof File && file.size > 0 ? file : onMissing();
};

/** Check the signed token and issue a fresh token before a refusal. */
export const withCsrfForm = async (
  request: Request,
  onInvalid: ResponseHandler<[message: string, status: number]>,
  handler: ResponseHandler<[form: FormParams]>,
  skipStash = false,
): Promise<Response> => {
  const { form, formCsrf } = await parseFormWithCsrf(request);

  // A capability link must never enter the form stash.
  if (skipStash) clearSavedFormData();
  else setSavedFormData(form);

  if (formCsrf && (await verifySignedCsrfToken(formCsrf))) {
    return handler(form);
  }

  await signCsrfToken();
  return onInvalid(csrfInvalidFormMessage(), 403);
};

/**
 * Record the form a redirect targeted (`?form=`) so a matching CsrfForm renders
 * the flash inline, and return the flash for callers that need it. The flash
 * itself is already in the request context (set by middleware). The Layout
 * backstop or the targeted form renders it. Handlers no longer thread it.
 */
export const applyFlash = (request: Request): Flash => {
  setFlashFormId(getSearchParam(request, "form"));
  return getFlash();
};
