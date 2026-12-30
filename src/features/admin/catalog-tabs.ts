import { OVERVIEW_TAB } from "#features/admin/entity-pages.ts";
import type { AuthSession } from "#features/auth/index.ts";
import { isStaffRole } from "#types";

export const staffOnly = (session: AuthSession): boolean =>
  isStaffRole(session.adminLevel);

/** Only staff can see customer details on a group or listing. */
export const catalogTabs = <Overview, Attendees>({
  overview,
  attendees,
}: {
  overview: Overview;
  attendees: Attendees;
}) => [
  { ...OVERVIEW_TAB, ...overview, visibleWhen: staffOnly },
  {
    ...attendees,
    labelKey: "entity.tab.attendees",
    slug: "attendees",
    visibleWhen: staffOnly,
  },
];
