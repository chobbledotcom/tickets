// effects: pure
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { ReturnUrlField } from "#shared/return-url-field.tsx";
import {
  AdminSaveForm,
  adminSaveFormComponent,
} from "#templates/components/admin-form.tsx";

export type RenderedFieldsSaveForm = (
  action: string,
  fieldsHtml: string,
) => JSX.Element;

export const renderedFieldsSaveForm =
  (submitLabel: string, legend: string): RenderedFieldsSaveForm =>
  (action, fieldsHtml) => (
    <AdminSaveForm action={action} legend={legend} submitLabel={submitLabel}>
      <Raw html={fieldsHtml} />
    </AdminSaveForm>
  );

type ConfirmFormProps = {
  action: string;
  legend: string;
  name?: string;
  label?: string;
  buttonText: string;
  danger?: boolean;
  returnUrl?: string | undefined;
  id?: string;
  hiddenFields?: Record<string, string>;
  confirmName?: boolean;
  children?: Child;
};

export const ConfirmForm = adminSaveFormComponent<ConfirmFormProps>(
  ({
    legend,
    name,
    label,
    buttonText,
    danger = true,
    returnUrl,
    hiddenFields,
    confirmName = true,
    children,
  }) => ({
    legend,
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
