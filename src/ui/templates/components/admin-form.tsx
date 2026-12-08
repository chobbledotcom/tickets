// effects: pure
import type { Child } from "#jsx/jsx-runtime.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";

/** Supply one legend, supply the sections, or keep the controls beside their subject. */
export type AdminFormLayout =
  | { legend: string; layout?: never }
  | { layout: "inline" | "sections"; legend?: never };

type LayoutProps = AdminFormLayout & {
  children?: Child;
  class?: string | undefined;
};

const formProps = <P extends LayoutProps>({
  legend,
  layout,
  children,
  ...props
}: P) => ({
  ...props,
  children:
    legend === undefined ? (
      children
    ) : (
      <AdminFieldset legend={legend}>{children}</AdminFieldset>
    ),
  class:
    layout === "inline"
      ? props.class
        ? `${props.class} inline`
        : "inline"
      : props.class,
});

const withAdminLayout =
  <P extends LayoutProps>(
    render: (props: ReturnType<typeof formProps<P>>) => JSX.Element,
  ) =>
  (props: P): JSX.Element =>
    render(formProps(props));

export const AdminPostForm = withAdminLayout<
  Parameters<typeof CsrfForm>[0] & AdminFormLayout
>(CsrfForm);
export const AdminSaveForm = withAdminLayout<
  Parameters<typeof SaveForm>[0] & AdminFormLayout
>(SaveForm);

export const AdminGetForm = (
  props: AdminFormLayout & {
    action?: string;
    children: Child;
    class?: string;
    id?: string;
  },
): JSX.Element => <form {...formProps(props)} method="get" />;

export const adminSaveFormComponent =
  <P extends { action: string; id?: string }>(
    toForm: (
      props: P,
    ) => Omit<Parameters<typeof SaveForm>[0], "action" | "id"> &
      AdminFormLayout,
  ) =>
  (props: P): JSX.Element => (
    <AdminSaveForm action={props.action} id={props.id} {...toForm(props)} />
  );
