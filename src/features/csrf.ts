/**
 * Form parsing and CSRF utilities
 */

import { lowerContentType } from "#routes/content-type-rules.ts";
import { getSearchParam } from "#routes/url.ts";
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

export class InvalidFormDataError extends Error {}

/** Only a parse error warrants a 400. Let transport errors propagate. */
export const readFormData = (request: Request): Promise<FormData> =>
  request.formData().catch((error: unknown) => {
    if (!(error instanceof TypeError)) throw error;
    throw new InvalidFormDataError("Invalid form data", { cause: error });
  });

/** A multipart form carries the same text fields as a URL-encoded form. */
export const parseFormData = async (request: Request): Promise<FormParams> => {
  if (lowerContentType(request) !== "multipart/form-data") {
    return new FormParams(await request.text());
  }
  return formDataToParams(await readFormData(request));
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

/** CSRF form result type */
export type CsrfFormResult =
  | { ok: true; form: FormParams }
  | { ok: false; response: Response };

/**
 * Parse form with CSRF validation.
 * Verifies the form token's HMAC signature and expiry.
 * On failure, generates a fresh token (stored for CsrfForm) before calling onInvalid.
 */
export const requireCsrfForm = async (
  request: Request,
  onInvalid: () => Response | Promise<Response>,
): Promise<CsrfFormResult> => {
  const { form, formCsrf } = await parseFormWithCsrf(request);

  if (formCsrf && (await verifySignedCsrfToken(formCsrf))) {
    setSavedFormData(form);
    return { form, ok: true };
  }

  clearSavedFormData();
  await signCsrfToken();
  return { ok: false, response: await onInvalid() };
};

/**
 * Parse a CSRF-protected form, re-rendering the form on invalid CSRF.
 * Centralizes the default invalid/expired message.
 * On failure, generates a fresh token (stored for CsrfForm) and calls onInvalid.
 */
export const withCsrfForm = async (
  request: Request,
  onInvalid: (message: string, status: number) => Response | Promise<Response>,
  handler: ResponseHandler<[form: FormParams]>,
): Promise<Response> => {
  const csrf = await requireCsrfForm(request, () =>
    onInvalid(csrfInvalidFormMessage(), 403),
  );
  return csrf.ok ? handler(csrf.form) : csrf.response;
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
