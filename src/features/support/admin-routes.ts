import { defineAdminRoutes } from "#features/admin/route-tables.ts";
/**
 * Admin Support page routes — let the site operator message the platform host.
 *
 * Available only when ADMIN_EMAIL_ADDRESS is configured (the env var that also
 * powers the superuser system). Owner-only, matching the superuser feature it
 * is tied to. The page shows the host's SUPPORT_PAGE_TEXT and, when a business
 * email exists, a message form that delivers to the host.
 */

import { addPageImageUrls } from "#db/image-urls.ts";
import {
  adminRedirect,
  htmlResponse,
  notFoundResponse,
} from "#features/http/response.ts";
import {
  authResponsePageRoute,
  formPolicyAt,
} from "#features/http/route-gates.ts";
import { t } from "#i18n";
import { isSupportEnabled } from "#shared/admin-email.ts";
import { adminPattern } from "#shared/admin-surface/index.ts";
import { createAuthedFormRoute } from "#shared/app-forms.ts";
import { getSupportForm } from "#shared/forms/contact.ts";
import { messageFailureText } from "#shared/inbound-message.ts";
import { bestEffort } from "#shared/logger.ts";
import {
  getSupportPageText,
  isSupportFormActive,
  recordSupportSubmission,
  sendSupportMessage,
  supportNagLabel,
} from "./messages.ts";
import { adminSupportPage } from "./templates.tsx";

const SUPPORT_PATH = adminPattern("support");

/** GET /admin/support — the page answers 404 when support is off. */
const supportGetRoute = authResponsePageRoute(SUPPORT_PATH)(
  async (session, _request, flash) => {
    if (!isSupportEnabled()) return notFoundResponse();
    const supportText = getSupportPageText();
    await addPageImageUrls([supportText]);
    return htmlResponse(
      adminSupportPage({
        error: flash.error,
        formActive: isSupportFormActive(),
        nagLabel: supportNagLabel(),
        session,
        success: flash.success,
        supportText,
      }),
    );
  },
);

/** Only the site's business email can identify the sender. */
const handleSupportPost = createAuthedFormRoute({
  auth: formPolicyAt(SUPPORT_PATH),
  form: getSupportForm,
  loadContext: () => Promise.resolve(isSupportFormActive() ? true : null),
  onInvalid: ({ error }) => adminRedirect("support", {}, error, false),
  onValid: async ({ values: { message } }) => {
    const result = await sendSupportMessage(message);
    if (result !== "sent") {
      return adminRedirect("support", {}, messageFailureText(result), false);
    }
    await bestEffort("Record support message time", recordSupportSubmission);
    return adminRedirect("support", {}, t("support.message_sent"), true);
  },
});

/** Support routes */
export const adminHandlers = defineAdminRoutes({
  ...supportGetRoute,
  "POST /admin/support": handleSupportPost,
});
