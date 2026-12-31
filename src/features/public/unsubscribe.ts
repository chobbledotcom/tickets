/**
 * Public unsubscribe / resubscribe routes for marketing emails.
 *
 * The link carries an opaque contact hash (HMAC), so the address is never
 * exposed and state only changes via POST. No login required — recipients act
 * on their own address via the capability in their link.
 */

import {
  forgetContact,
  isHashUnsubscribed,
  resubscribeHash,
  unsubscribeHash,
} from "#db/contact-preferences.ts";
import {
  errorRedirect,
  infoRedirect,
  publicPageResponse,
  redirect,
} from "#features/http/response.ts";
import { t } from "#i18n";
import { createFormRoute } from "#shared/app-forms.ts";
import { signCsrfToken } from "#shared/csrf.ts";
import { encodedAfter } from "#shared/encoded-after.ts";
import { getFlash } from "#shared/flash/context.ts";
import {
  contactHashOrNull,
  unsubscribeForm,
} from "#shared/forms/unsubscribe.ts";
import { unsubscribePage } from "#templates/public/unsubscribe.tsx";

const UNSUBSCRIBE_PATH = "/unsubscribe";
const pagePath = encodedAfter(`${UNSUBSCRIBE_PATH}?email=`);

/** GET /unsubscribe?email=<hash> — show current status and the toggle form. */
export const handleUnsubscribeGet = async (
  request: Request,
): Promise<Response> => {
  await signCsrfToken();
  const flash = getFlash();
  const hash = contactHashOrNull(new URL(request.url).searchParams);
  const unsubscribed = hash ? await isHashUnsubscribed(hash) : false;
  return publicPageResponse(() =>
    unsubscribePage({
      error: flash.error,
      hash,
      info: flash.info,
      success: flash.success,
      unsubscribed,
    }),
  );
};

const unsubscribeRoute = createFormRoute({
  form: unsubscribeForm,
  onInvalid: (failure) => {
    const { error } = failure;
    if ("status" in failure) {
      return publicPageResponse(
        () => unsubscribePage({ error, hash: null, unsubscribed: false }),
        failure.status,
      );
    }
    const hash = contactHashOrNull(failure.form);
    return errorRedirect(hash ? pagePath(hash) : UNSUBSCRIBE_PATH, error);
  },
  onValid: async ({ values: { action, email: hash } }): Promise<Response> => {
    switch (action) {
      case "resubscribe":
        await resubscribeHash(hash);
        return redirect(
          pagePath(hash),
          t("unsubscribe.resubscribed_flash"),
          true,
        );
      case "forget":
        await forgetContact(hash);
        return redirect(UNSUBSCRIBE_PATH, t("unsubscribe.deleted_flash"), true);
      case "unsubscribe":
        await unsubscribeHash(hash);
        return infoRedirect(
          pagePath(hash),
          t("unsubscribe.unsubscribed_flash"),
        );
    }
  },
  skipStash: true,
});

/** POST /unsubscribe — toggle subscription state for the link's hash. */
export const handleUnsubscribePost = (request: Request): Promise<Response> =>
  unsubscribeRoute(request, {});
