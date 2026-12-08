// effects: pure
import type { Child } from "#jsx/jsx-runtime.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { type IconName, SubmitButton } from "#templates/components/actions.tsx";

export const SaveForm = ({
  submitLabel,
  submitIcon = "save",
  submitClass,
  disabled,
  children,
  ...rest
}: Parameters<typeof CsrfForm>[0] & {
  submitLabel: Child;
  /** Submit-button icon; defaults to the save icon. */
  submitIcon?: IconName;
  /** Class for the submit button, e.g. "danger" for a destructive action. */
  submitClass?: string;
  /** Disables the submit button, e.g. while a required choice is pending. */
  disabled?: boolean;
}): JSX.Element => (
  <CsrfForm {...rest}>
    {children}
    <SubmitButton
      icon={submitIcon}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(submitClass !== undefined ? { class: submitClass } : {})}
    >
      {submitLabel}
    </SubmitButton>
  </CsrfForm>
);
