// effects: pure
import { type Child, SafeHtml } from "#jsx/jsx-runtime.ts";
import { readOnlyBlock } from "#routes/app/read-only.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { siteMode } from "#shared/read-only-mode.ts";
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

const resolvedClass = (
  layout: AdminFormLayout["layout"],
  className: string | undefined,
): string | undefined =>
  layout === "inline"
    ? className
      ? `${className} inline`
      : "inline"
    : className;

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
  class: resolvedClass(layout, props.class),
});

const isPostBlocked = (action: string): boolean => {
  const mode = siteMode();
  if (mode === "normal") return false;
  const path = new URL(action, "http://localhost").pathname;
  return readOnlyBlock(path, "POST", mode) !== null;
};

/** Render a blocked POST form without a form tag or submit button. Action-only
 *  forms disappear, while forms with fields keep readable values disabled. */
const renderBlockedForm = ({
  children,
  class: className,
  id,
  layout,
  legend,
}: LayoutProps & { id?: string | undefined }): JSX.Element => {
  if (children === undefined) return new SafeHtml("");
  return (
    <div class={resolvedClass(layout, className)} id={id}>
      {legend === undefined ? (
        <fieldset disabled>{children}</fieldset>
      ) : (
        <AdminFieldset disabled legend={legend}>
          {children}
        </AdminFieldset>
      )}
    </div>
  );
};

const withAdminPostLayout =
  <P extends LayoutProps & { action: string; id?: string | undefined }>(
    render: (props: ReturnType<typeof formProps<P>>) => JSX.Element,
  ) =>
  (props: P): JSX.Element =>
    isPostBlocked(props.action)
      ? renderBlockedForm(props)
      : render(formProps(props));

export const AdminPostForm = withAdminPostLayout<
  Parameters<typeof CsrfForm>[0] & AdminFormLayout
>(CsrfForm);
export const AdminSaveForm = withAdminPostLayout<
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
