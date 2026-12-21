import {
  type ContactRecord,
  fromContactHashParam,
  getContactRecord,
  saveContactRecord,
} from "#db/contact-preferences.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import { t } from "#i18n";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import { type AuthSession, withAuth } from "#routes/auth.ts";
import { applyFlash } from "#routes/csrf.ts";
import { htmlResponse, notFoundResponse, redirect } from "#routes/response.ts";
import { formPolicyAt, pageGuardRun } from "#routes/route-gates.ts";
import type { TypedRouteHandler } from "#routes/router.ts";
import type { FormParams } from "#shared/form-data.ts";
import { readSubmittedMarkdown } from "#shared/forms/submitted-value.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  type ContactHistoryFormProps,
  contactHistoryPage,
} from "#templates/admin/contact-history.tsx";

/** Read one editable counter as a non-negative integer (blank/garbage → 0). */
const nonNegativeInt = (form: FormParams, field: string): number =>
  Math.max(0, form.getOptionalInt(field) ?? 0);

/** Build the record to save from the submitted form. The last-contacted
 * timestamp is preserved from the loaded record — it is shown read-only and is
 * not an operator-editable field. */
const recordFromForm = (
  form: FormParams,
  current: ContactRecord,
): ContactRecord => ({
  adminBookingCount: nonNegativeInt(form, "adminBookingCount"),
  adminNotes: readSubmittedMarkdown(form, "adminNotes"),
  contactCount: nonNegativeInt(form, "messages"),
  lastContact: current.lastContact,
  lastSubject: form.getString("lastSubject"),
  publicBookingCount: nonNegativeInt(form, "publicBookingCount"),
  sentCount: nonNegativeInt(form, "sentMessages"),
  visits: nonNegativeInt(form, "visits"),
});

const renderEditor = async (
  session: AuthSession,
  data: ContactHistoryFormProps,
): Promise<Response> => {
  await addPageImageUrls([data.record.adminNotes]);
  return htmlResponse(
    contactHistoryPage(session, data),
    data.formError ? 422 : 200,
  );
};

const handleContactHistoryGet: TypedRouteHandler<"GET /admin/history/:hmac"> = (
  request,
  { hmac },
) =>
  pageGuardRun("/admin/history/:hmac", request, async (session) => {
    if (isReadOnly()) return notFoundResponse();
    applyFlash(request);
    const record = await getContactRecord(
      fromContactHashParam(hmac),
      await requireRequestPrivateKey(),
    );
    return renderEditor(session, { hmac, record });
  });

/** POST /admin/history/:hmac — overwrite the contact record from the form. */
const handleContactHistoryPost: TypedRouteHandler<
  "POST /admin/history/:hmac"
> = (request, { hmac }) =>
  withAuth(
    request,
    formPolicyAt("/admin/history/:hmac"),
    async (session, form) => {
      const pk = await requireRequestPrivateKey();
      const hash = fromContactHashParam(hmac);
      const current = await getContactRecord(hash, pk);
      const updated = recordFromForm(form, current);
      if (updated.adminNotes.length > MAX_TEXTAREA_LENGTH) {
        return renderEditor(session, {
          formError: t("contact_history.note_too_long", {
            max: MAX_TEXTAREA_LENGTH,
          }),
          hmac,
          record: updated,
        });
      }
      await saveContactRecord(hash, updated);
      return redirect(
        `/admin/history/${hmac}`,
        t("contact_history.saved"),
        true,
      );
    },
  );

export const adminHandlers = defineAdminRoutes({
  "GET /admin/history/:hmac": handleContactHistoryGet,
  "POST /admin/history/:hmac": handleContactHistoryPost,
});
