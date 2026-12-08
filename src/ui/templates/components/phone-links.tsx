// effects: pure
/**
 * Inline `tel:` and WhatsApp links for a phone number (for example, an
 * attendee's). The number is normalised (for example, `07700 900000` →
 * `+447700900000`) for link hrefs while display keeps what was entered.
 * Renders nothing when the phone is blank. The links are dropped when the
 * number has no callable digits. Generic — usable anywhere a phone number is
 * shown.
 */

import { t } from "#i18n";
import { phoneLinks } from "#shared/phone.ts";
import { NewTabLink } from "#templates/components/new-tab-link.tsx";

export const PhoneLinks = ({
  phone,
  phonePrefix,
}: {
  phone: string;
  phonePrefix: string;
}): JSX.Element | null => {
  if (!phone) return null;
  const links = phoneLinks(phone, phonePrefix);
  return (
    <>
      {phone}
      {links && (
        <>
          {" "}
          <small>
            {"("}
            <a href={links.tel}>{t("attendee_detail.tel")}</a>
            {" / "}
            <NewTabLink href={links.whatsapp}>
              {t("attendee_detail.whatsapp")}
            </NewTabLink>
            {")"}
          </small>
        </>
      )}
    </>
  );
};
