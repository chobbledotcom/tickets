// effects: pure
/**
 * Declarative form schema for the public unsubscribe route (`POST /unsubscribe`).
 */

import { t } from "#i18n";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import { type Field, hiddenField } from "#shared/forms/field.ts";

/** A 32-byte contact hash in standard base64. The last digit has two zero pad bits. */
export const parseUnsubscribeHash = (value: string): string | null =>
  /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(value) ? value : null;

/** Public unsubscribe/resubscribe form: opaque contact hash plus action. */
export const getUnsubscribeForm = defineFieldsForm(
  () =>
    [
      hiddenField("email", {
        invalidMessage: t("unsubscribe.invalid_link_flash"),
        parse: parseUnsubscribeHash,
        raw: true,
        required: true as const,
        requiredMessage: t("unsubscribe.invalid_link_flash"),
      }),
      hiddenField("action"),
    ] as const satisfies readonly Field[],
);
