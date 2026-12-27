// effects: pure
import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { getSupportForm } from "#shared/forms/contact.ts";

export const MessageFields = ({
  children,
  form = getSupportForm(),
}: {
  children?: Child;
  form?: { renderField: (name: "message") => string };
}): JSX.Element => (
  <>
    {/* Do not restore a private message after a redirect. */}
    <Raw html={form.renderField("message")} />
    {children}
    <button type="submit">{t("common.send_message")}</button>
  </>
);
