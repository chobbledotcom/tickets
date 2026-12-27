import { OVERVIEW_TAB } from "#features/admin/entity-pages.ts";
import type { AuthSession } from "#features/auth.ts";
import { isStaffRole } from "#types";

export const staffOnly = (_entity: unknown, session: AuthSession): boolean =>
  isStaffRole(session.adminLevel);

/** Only staff can see customer details on a group or listing. */
export const catalogTabs = <Panel>({
  overview,
  attendees,
}: {
  overview: Panel;
  attendees: Panel;
}) => [
  { ...OVERVIEW_TAB, ...overview, visible: staffOnly },
  {
    ...attendees,
    labelKey: "entity.tab.attendees",
    slug: "attendees",
    visible: staffOnly,
  },
];
