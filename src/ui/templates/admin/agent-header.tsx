// effects: pure
/**
 * Bare page header for an agent-class user: just a title, no staff navigation,
 * since an agent can only ever reach the one page. Flagging the page as an
 * admin page makes the logout button appear in the footer.
 */

import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { markAdminFooter } from "#templates/admin/footer.tsx";

export const AgentHeader = ({
  surface,
  title,
}: {
  surface: AdminSurfaceContext;
  title: string;
}): JSX.Element => {
  markAdminFooter(surface);
  return (
    <header class="agent-header">
      <h1>{title}</h1>
    </header>
  );
};
