// effects: pure
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { IconName } from "#templates/components/actions.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { HeadedContent } from "#templates/components/prose-heading.tsx";

export const NewResourceForm = ({
  action,
  children,
  fieldsHtml,
  id,
  submitIcon = "plus",
  submitLabel,
  title,
}: {
  action: string;
  children?: Child;
  fieldsHtml: string;
  id?: string;
  submitLabel: string;
  submitIcon?: IconName;
  title: string;
}): JSX.Element => (
  <HeadedContent heading={title}>
    <AdminSaveForm
      action={action}
      id={id}
      legend={title}
      submitIcon={submitIcon}
      submitLabel={submitLabel}
    >
      <Raw html={fieldsHtml} />
      {children}
    </AdminSaveForm>
  </HeadedContent>
);
