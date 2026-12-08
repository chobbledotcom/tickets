// effects: pure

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
            <NewTabLink
              href={links.whatsapp}
              title={t("attendee_detail.whatsapp_title")}
            >
              {t("attendee_detail.whatsapp")}
            </NewTabLink>
            {")"}
          </small>
        </>
      )}
    </>
  );
};
