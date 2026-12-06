// effects: pure
/**
 * Shared opener for the settings-family pages (settings, advanced settings,
 * debug). Each one is a themed admin page that always closes with the settings
 * guide footer. This shell owns that shape, so each page only declares its
 * title, route, and body.
 */

import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import type { AdminSession, Theme } from "#types";

/** Open a settings page. Pass the title and the route that the nav marks. Then
 * pass the session and the saved theme of the site, then the page body. The
 * settings guide footer always follows the body. */
export const settingsPage =
  (title: string, route: AdminDestinationId) =>
  (session: AdminSession, theme: Theme) =>
  (body: JSX.Element): string =>
    renderAdminPageSpec({
      body,
      guide: true,
      route,
      session,
      theme,
      title,
    });
