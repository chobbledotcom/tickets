// effects: pure
/**
 * Renewal-specific page templates. The picker itself is rendered by
 * `ticketPage` (shared with /ticket and /g/<slug>). This file only holds
 * the error page shown when no qualifying renewal tier is configured.
 */

import { t } from "#i18n";
import { simplePublicPage } from "#templates/public/prose-page.tsx";

type RenewalErrorPageProps = {
  siteName: string;
};

/** Render the renewal error page (no qualifying renewal tier exists) */
export const renewalErrorPage = ({ siteName }: RenewalErrorPageProps): string =>
  simplePublicPage(
    t("public_renewal.unavailable"),
    t("public_renewal.unavailable"),
  )(
    <p>
      {t("public_renewal.link_invalid_for", {
        siteName,
      })}{" "}
      {t("public_renewal.contact_support")}
    </p>,
  );
