// effects: pure
/**
 * Declarative form schema for the public unsubscribe route (`POST /unsubscribe`).
 */

import { t } from "#i18n";
import { defineFieldsForm } from "#shared/forms/definition.ts";
import { type Field, hiddenField } from "#shared/forms/field.ts";

const getUnsubscribeFields = () =>
  [
    hiddenField("email", {
      required: true as const,
      requiredMessage: t("unsubscribe.invalid_link_flash"),
    }),
    hiddenField("action"),
  ] as const satisfies readonly Field[];

/** Public unsubscribe/resubscribe form: opaque contact hash plus action. */
export const getUnsubscribeForm = defineFieldsForm(getUnsubscribeFields);
