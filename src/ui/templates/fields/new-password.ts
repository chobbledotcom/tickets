// effects: pure
import { t } from "#i18n";
import type { Field, InputField } from "#shared/forms/field.ts";
import { MAX_INPUT_LENGTH, PASSWORD_MIN_LENGTH } from "#shared/limits.ts";

/** Older passwords can exceed the limit for a new password. */
const NEW_PASSWORD_FIELD = {
  autocomplete: "new-password",
  maxlength: MAX_INPUT_LENGTH,
  minlength: PASSWORD_MIN_LENGTH,
  raw: true,
  required: true,
  type: "password",
} as const;

/* jscpd:ignore-start -- static data, not code */
const PASSWORD_COPY = {
  adminPassword: {
    confirm: "fields.setup.confirm_password",
    hintKey: "fields.setup.password_hint",
    labelKey: "fields.setup.password",
    minimum: "error.password_min",
    mismatch: "error.passwords_mismatch",
  },
  newPassword: {
    confirm: "fields.change_password.confirm",
    hintKey: "fields.setup.password_hint",
    labelKey: "fields.change_password.new",
    minimum: "error.new_password_min",
    mismatch: "error.new_passwords_mismatch",
  },
  password: {
    confirm: "join.set_password.confirm_password",
    hintKey: "join.set_password.min_chars",
    labelKey: "join.set_password.password",
    minimum: "error.password_min",
    mismatch: "error.passwords_mismatch",
  },
} as const;
/* jscpd:ignore-end */

export const newPasswordPair = <Name extends keyof typeof PASSWORD_COPY>(
  name: Name,
) => {
  const keys = PASSWORD_COPY[name];
  const confirmName = `${name}Confirm` as const;
  type Pair = Record<Name | typeof confirmName, string>;
  const minimum = (password: string) =>
    password.length < PASSWORD_MIN_LENGTH ? t(keys.minimum) : null;
  const match = (values: Pair) =>
    values[name] === values[confirmName] ? null : t(keys.mismatch);
  const fields = (rule: Pick<InputField, "validate"> = {}) =>
    [
      {
        ...NEW_PASSWORD_FIELD,
        ...rule,
        hint: t(keys.hintKey),
        label: t(keys.labelKey),
        name,
      },
      { ...NEW_PASSWORD_FIELD, label: t(keys.confirm), name: confirmName },
    ] as const satisfies readonly Field[];
  return {
    fields,
    match,
    minimum,
    validate: (values: Pair) => minimum(values[name]) ?? match(values),
  };
};
