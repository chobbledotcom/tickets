// effects: pure
/**
 * A tiny inline form with one small text button, for per-row actions like
 * "remove". Posting through a form
 * keeps every state-changing action a CSRF-checked POST, never a bare link.
 */

import { AdminPostForm } from "#templates/components/admin-form.tsx";

export const InlineFormButton = ({
  action,
  title,
  children,
}: {
  action: string;
  title?: string | undefined;
  children: JSX.Element | string;
}): JSX.Element => (
  <AdminPostForm action={action} layout="inline">
    <button class="link-button small" title={title} type="submit">
      {children}
    </button>
  </AdminPostForm>
);
