import {
  overviewTab,
  type PanelLoader,
  type TabDef,
} from "#routes/admin/entity-pages.ts";
import type { AuthSession } from "#routes/auth.ts";
import { isStaffRole } from "#types";

export const staffOnly = (_entity: unknown, session: AuthSession): boolean =>
  isStaffRole(session.adminLevel);

/** Only staff can see customer details on a group or listing. */
export const catalogTabs = <E>({
  overview,
  attendees,
}: {
  overview: PanelLoader<E>;
  attendees: PanelLoader<E>;
}): TabDef<E>[] => [
  { ...overviewTab(overview), visible: staffOnly },
  {
    labelKey: "entity.tab.attendees",
    loadPanel: attendees,
    slug: "attendees",
    visible: staffOnly,
  },
];
