// effects: pure
import type { MessageGroup } from "#locales/message-groups.generated.ts";

/** Copy used by the public layout and navigation. */
export const PUBLIC_SHELL_MESSAGE_GROUPS = [
  "common",
  "nav",
  "nouns",
] as const satisfies readonly MessageGroup[];

/** Copy used by the admin layout itself, independent of the page it wraps:
 *  the public shell's copy and the admin copy. The layout carries the
 *  editor's image picker, the shared modal shell, and the guide link under
 *  the body, so their copy is here. */
export const ADMIN_SHELL_MESSAGE_GROUPS = [
  ...PUBLIC_SHELL_MESSAGE_GROUPS,
  "activity-log",
  "admin-shell",
  "guide-sections",
  "images",
  "modal",
] as const satisfies readonly MessageGroup[];

/** Add route-owned copy to the shared public shell. */
export const publicMessageGroups = (
  ...groups: readonly MessageGroup[]
): readonly MessageGroup[] => [...PUBLIC_SHELL_MESSAGE_GROUPS, ...groups];

/** The copy a listings discovery page renders: listing cards, their
 *  availability, and the public page shell. The default /listings page and a
 *  category page read the same set. */
export const PUBLIC_LISTINGS_MESSAGE_GROUPS = publicMessageGroups(
  "attributes",
  "availability",
  "public-site",
  "tickets",
);

export const SETUP_MESSAGE_GROUPS = [
  "common",
  "login",
  "setup",
  "validation",
] as const satisfies readonly MessageGroup[];

export const JOIN_MESSAGE_GROUPS = [
  "common",
  "login",
  "validation",
] as const satisfies readonly MessageGroup[];

/** The admin API imports its resource definitions as one router. A resource
 *  that reuses its form's own refusal messages adds that catalog to the
 *  scope: site-pages, attendee-statuses and attributes do. */
/* jscpd:ignore-start -- a list of strings, not code */
export const ADMIN_API_MESSAGE_GROUPS = [
  "activity-log",
  "attendees",
  "attributes",
  "categories",
  "common",
  "entity-pages",
  "features",
  "groups",
  "holidays",
  "images",
  "listings-table",
  "modifiers",
  "notes",
  "questions",
  "redirects",
  "reviews",
  "servicing",
  "site-pages",
  "statuses",
  "stock",
  "validation",
] as const satisfies readonly MessageGroup[];
/* jscpd:ignore-end */

export const PUBLIC_API_MESSAGE_GROUPS = [
  "availability",
  "groups",
  "order",
  "payment",
  "tickets",
  "validation",
] as const satisfies readonly MessageGroup[];

export const PAYMENT_CALLBACK_MESSAGE_GROUPS = [
  "payment",
  "validation",
] as const satisfies readonly MessageGroup[];
