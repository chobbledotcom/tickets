/**
 * The bulk-email compose form seam: the compose path plus the validation
 * every owner POST that starts from the compose form runs first.
 */

import { t } from "#i18n";
import { formPost } from "#routes/auth.ts";
import { errorRedirect } from "#routes/response.ts";
import { formPolicyAt } from "#routes/route-gates.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { validateDraftInput } from "#shared/bulk-email.ts";
import {
  targetFromForm,
  targetQuery,
} from "#shared/bulk-email-targets/registry.ts";
import type { BulkEmailTarget } from "#shared/bulk-email-targets/types.ts";
import type { FormParams } from "#shared/form-data.ts";
import { readSubmittedMarkdown } from "#shared/forms/submitted-value.ts";
import type { RequestRoute } from "#shared/response-steps.ts";

export const COMPOSE_PATH = adminPattern("emails");

export type ValidatedEmailForm = {
  target: BulkEmailTarget;
  subject: string;
  body: string;
  marketing: boolean;
};

/** Check the target and message before the site stores a draft or template. */
const validateFormBody = async (
  form: FormParams,
): Promise<Response | ValidatedEmailForm> => {
  const target = await targetFromForm(form);
  if (!target) {
    return errorRedirect(
      COMPOSE_PATH,
      t("bulk_email.listing_gone"),
      undefined,
      404,
    );
  }
  const validation = validateDraftInput({
    body: readSubmittedMarkdown(form, "body"),
    marketing: form.getFlag("marketing"),
    subject: form.getString("subject"),
    target,
  });
  if (!validation.valid) {
    return errorRedirect(
      `${COMPOSE_PATH}${targetQuery(target)}`,
      validation.error,
      "bulk-email",
    );
  }
  return {
    body: validation.draft.body,
    marketing: validation.draft.marketing,
    subject: validation.draft.subject,
    target,
  };
};

/** Pass the checked fields and the raw form to the owner action. */
export const validatedEmailPost = (
  pattern: string,
  next: (fields: ValidatedEmailForm, form: FormParams) => Promise<Response>,
): RequestRoute =>
  formPost(formPolicyAt(pattern))(async (form) => {
    const result = await validateFormBody(form);
    return result instanceof Response ? result : next(result, form);
  });
