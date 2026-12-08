// effects: pure

import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { ReturnUrlField } from "#shared/return-url-field.tsx";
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
  submitIcon?: IconName;
  submitClass?: string;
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

/** Build save forms for fields already rendered by a form schema. */
export type RenderedFieldsSaveForm = (
  action: string,
  fieldsHtml: string,
) => JSX.Element;

export const renderedFieldsSaveForm =
  (submitLabel: string): RenderedFieldsSaveForm =>
  (action: string, fieldsHtml: string): JSX.Element => (
    <SaveForm action={action} submitLabel={submitLabel}>
      <Raw html={fieldsHtml} />
    </SaveForm>
  );

export const saveFormComponent =
  <P extends { action: string; id?: string }>(
    toForm: (props: P) => {
      submitLabel: string;
      submitIcon?: IconName;
      submitClass?: string;
      enctype?: string;
      class?: string;
      children: Child;
    },
  ) =>
  (props: P): JSX.Element => {
    const { children, ...form } = toForm(props);
    return (
      <SaveForm action={props.action} id={props.id} {...form}>
        {children}
      </SaveForm>
    );
  };

type ConfirmFormProps = {
  action: string;
  name?: string;
  label?: string;
  buttonText: string;
  danger?: boolean;
  returnUrl?: string | undefined;
  id?: string;
  hiddenFields?: Record<string, string>;
  /** When false, omit the type-the-name input — a plain are-you-sure page. */
  confirmName?: boolean;
  children?: Child;
};

export const ConfirmForm = saveFormComponent<ConfirmFormProps>(
  ({
    name,
    label,
    buttonText,
    danger = true,
    returnUrl,
    hiddenFields,
    confirmName = true,
    children,
  }) => ({
    submitIcon: danger ? "trash-2" : "check",
    submitLabel: buttonText,
    ...(danger ? { submitClass: "danger" } : {}),
    children: (
      <>
        {children && <div class="prose">{children}</div>}
        <ReturnUrlField returnUrl={returnUrl} />
        {hiddenFields && hiddenInputs(Object.entries(hiddenFields))}
        {confirmName && (
          <label>
            {label}
            <input
              autocomplete="off"
              name="confirmIdentifier"
              placeholder={name}
              required
              type="text"
            />
          </label>
        )}
      </>
    ),
  }),
);
