// effects: pure
/**
 * Bare page header for an agent-class user: just a title, no staff navigation,
 * since an agent can only ever reach the one page. Flagging the page as an
 * admin page makes the logout button appear in the footer.
 */

import { markAdminFooter } from "#templates/admin/footer.tsx";
import type { SurfaceViewer } from "#templates/components/surface-link.tsx";

export const AgentHeader = ({
  surface,
  title,
}: {
  surface: SurfaceViewer;
  title: string;
}): JSX.Element => {
  markAdminFooter(surface);
  return (
    <header class="agent-header">
      <h1>{title}</h1>
    </header>
  );
};
