// effects: pure
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";

export const MessageFields = ({
  children,
}: {
  children?: Child;
}): JSX.Element => (
  <>
    <label>
      {t("common.message")}
      <textarea
        maxlength={MAX_TEXTAREA_LENGTH}
        name="message"
        required
      ></textarea>
    </label>
    {children}
    <button type="submit">{t("common.send_message")}</button>
  </>
);
