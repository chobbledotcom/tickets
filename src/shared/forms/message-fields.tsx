// effects: pure
import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { getSupportForm } from "#shared/forms/contact.ts";

export const MessageFields = ({
  children,
  fieldsHtml = getSupportForm().render(),
}: {
  children?: Child;
  fieldsHtml?: string;
}): JSX.Element => (
  <>
    <Raw html={fieldsHtml} />
    {children}
    <button type="submit">{t("common.send_message")}</button>
  </>
);
