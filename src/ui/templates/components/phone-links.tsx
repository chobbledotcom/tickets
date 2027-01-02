// effects: pure

import { settingsRead } from "#db/settings/read.ts";
import { t } from "#i18n";
import { phoneLinks } from "#shared/phone.ts";
import { NewTabLink } from "./new-tab-link.tsx";

export const PhoneLinks = ({
  phone,
}: {
  phone: string;
}): JSX.Element | null => {
  if (!phone) return null;
  const links = phoneLinks(phone, settingsRead.phonePrefix);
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
