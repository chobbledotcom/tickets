/** Example bodies of the standard CRUD admin API resources. Each resource
 *  defines its create fields once and spreads them into its example row.
 *  Named records derive their delete confirmation from `example.name`. */

import type {
  AdminApiCategory,
  CreateCategoryBody,
  UpdateCategoryBody,
} from "#features/categories/api-schema.ts";
import type {
  CreateGroupBody,
  UpdateGroupBody,
} from "#features/groups/api-schema.ts";
import type {
  ADMIN_API_RESOURCES,
  AdminApiAttendeeStatus,
  AdminApiCreateAttendeeStatusBody,
  AdminApiHoliday,
} from "#shared/admin-api-resources.ts";
import type { SnakeCased } from "#shared/column-names.ts";
import type { ApiBody } from "#shared/rest/api-body-fields.ts";
import type { Group } from "#types";

const CATEGORY_CREATE_BODY = {
  description: "Hands-on classes and studio sessions.",
  name: "Workshops",
} satisfies CreateCategoryBody;

export const CATEGORY_DOCS = {
  createBody: CATEGORY_CREATE_BODY,
  example: {
    ...CATEGORY_CREATE_BODY,
    group_ids: [],
    id: 4,
    listing_ids: [],
    parent_category_id: null,
    slug: "workshops",
  } satisfies AdminApiCategory,
  updateBody: {
    name: "Workshops (Updated)",
  } satisfies UpdateCategoryBody,
};

const GROUP_CREATE_BODY = {
  description: "Workshops running through the summer.",
  max_attendees: 50,
  name: "Summer Series",
} satisfies CreateGroupBody;

export const GROUP_DOCS = {
  createBody: GROUP_CREATE_BODY,
  example: {
    ...GROUP_CREATE_BODY,
    category_ids: [],
    hidden: false,
    hide_package_listings: false,
    id: 3,
    is_package: false,
    scan_checks_in_all_listings: false,
    show_hidden_listings: true,
    slug: "summer-series",
    terms_and_conditions: "",
  } satisfies SnakeCased<Omit<Group, "slugIndex">> & { category_ids: number[] },
  updateBody: {
    hidden: true,
    name: "Summer Series (Updated)",
  } satisfies UpdateGroupBody,
};

const REVIEW_CREATE_BODY = {
  date: "2026-11-01",
  items: [{ item_id: 1, item_type: "listing" }],
  name: "Ada",
  rating: 5,
  text: "Lovely winter box.",
  url: "https://example.com/reviews/ada",
};

export const REVIEW_DOCS = {
  createBody: REVIEW_CREATE_BODY,
  example: { ...REVIEW_CREATE_BODY, id: 1 },
  updateBody: { name: "Ada B" },
};

const HOLIDAY_CREATE_BODY = {
  end_date: "2025-12-26",
  name: "Christmas",
  start_date: "2025-12-25",
} satisfies ApiBody<typeof ADMIN_API_RESOURCES.holidays.createBodySchema>;

export const HOLIDAY_DOCS = {
  createBody: HOLIDAY_CREATE_BODY,
  example: { ...HOLIDAY_CREATE_BODY, id: 5 } satisfies AdminApiHoliday,
  updateBody: { name: "Christmas Break" } satisfies ApiBody<
    typeof ADMIN_API_RESOURCES.holidays.updateBodySchema
  >,
};

const REDIRECT_CREATE_BODY = {
  from_path: "/old-page",
  to_url: "/new-page",
} satisfies ApiBody<typeof ADMIN_API_RESOURCES.redirects.createBodySchema>;

export const REDIRECT_DOCS = {
  createBody: REDIRECT_CREATE_BODY,
  deleteBody: { confirm_identifier: REDIRECT_CREATE_BODY.from_path },
  example: { ...REDIRECT_CREATE_BODY, id: 3 },
  // A redirect is never edited, so no update route is documented.
  updateBody: {},
};

/** The create body a caller copies: a reservation the caller adds beside the
 *  seeded default, with a deposit of a quarter of the total. */
const ATTENDEE_STATUS_CREATE_BODY = {
  is_paid_default: false,
  is_public_default: false,
  is_reservation: true,
  name: "Reserved",
  reservation_amount: "25%",
} satisfies AdminApiCreateAttendeeStatusBody;

export const ATTENDEE_STATUS_DOCS = {
  createBody: ATTENDEE_STATUS_CREATE_BODY,
  deleteBody: { confirm_identifier: ATTENDEE_STATUS_CREATE_BODY.name },
  /** Example status response: the seeded default every new site starts with. */
  example: {
    id: 1,
    is_paid_default: true,
    is_public_default: true,
    is_reservation: false,
    name: "Confirmed",
    reservation_amount: "0",
  } satisfies AdminApiAttendeeStatus,
  updateBody: {
    name: "Reserved seat",
  } satisfies Partial<AdminApiCreateAttendeeStatusBody>,
};
