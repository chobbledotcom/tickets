// effects: pure
import { t } from "#i18n";
import {
  type UnsubscribeAction,
  unsubscribeActionOrNull,
} from "#shared/forms/unsubscribe-action.ts";
import type { ValidationResult } from "#shared/forms/validation.ts";

/** A contact hash has 32 bytes. Its last base64 digit has two zero pad bits. */
export const contactHashOrNull = (params: URLSearchParams): string | null => {
  const hash = params.get("email") ?? "";
  return /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(hash) ? hash : null;
};

type UnsubscribeValues = { action: UnsubscribeAction; email: string };

/** Read both fields verbatim. Only an absent action means unsubscribe. */
export const unsubscribeForm = {
  validate(form: URLSearchParams): ValidationResult<UnsubscribeValues> {
    const email = contactHashOrNull(form);
    if (!email) {
      return { error: t("unsubscribe.invalid_link_flash"), valid: false };
    }
    const action = unsubscribeActionOrNull(form);
    return action === null
      ? { error: t("unsubscribe.invalid_action_flash"), valid: false }
      : { valid: true, values: { action, email } };
  },
};
