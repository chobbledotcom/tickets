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
import { t } from "#i18n";
import { withCsrfForm } from "#routes/csrf.ts";
import { flashForPage } from "#routes/flash-for-page.ts";
import {
  infoRedirect,
  publicPageResponse,
  redirect,
} from "#routes/response.ts";
import { encodedAfter } from "#shared/encoded-after.ts";
import { unsubscribeActionOrNull } from "#shared/forms/unsubscribe-action.ts";
import { unsubscribePage } from "#templates/public/unsubscribe.tsx";

const pagePath = encodedAfter("/unsubscribe?email=");

/** A contact hash has 32 bytes. Its last base64 digit has two zero pad bits. */
const contactHashOrNull = (params: URLSearchParams): string | null => {
  const hash = params.get("email") ?? "";
  return /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(hash) ? hash : null;
};

/** GET /unsubscribe?email=<hash> — show current status and the toggle form. */
export const handleUnsubscribeGet = async (
  request: Request,
): Promise<Response> => {
  const flash = await flashForPage(request);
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

/** POST /unsubscribe — toggle subscription state for the link's hash. */
export const handleUnsubscribePost = (request: Request): Promise<Response> =>
  withCsrfForm(
    request,
    (message, status) =>
      publicPageResponse(
        () =>
          unsubscribePage({
            error: message,
            hash: null,
            unsubscribed: false,
          }),
        status,
      ),
    async (form): Promise<Response> => {
      const hash = contactHashOrNull(form);
      if (!hash) {
        return redirect(
          "/unsubscribe",
          t("unsubscribe.invalid_link_flash"),
          false,
        );
      }
      switch (unsubscribeActionOrNull(form)) {
        case null:
          return redirect(
            pagePath(hash),
            t("unsubscribe.invalid_action_flash"),
            false,
            { form: new URLSearchParams() },
          );
        case "resubscribe":
          await resubscribeHash(hash);
          return redirect(
            pagePath(hash),
            t("unsubscribe.resubscribed_flash"),
            true,
          );
        case "forget":
          await forgetContact(hash);
          return redirect("/unsubscribe", t("unsubscribe.deleted_flash"), true);
        case "unsubscribe":
          await unsubscribeHash(hash);
          return infoRedirect(
            pagePath(hash),
            t("unsubscribe.unsubscribed_flash"),
          );
      }
    },
  );
