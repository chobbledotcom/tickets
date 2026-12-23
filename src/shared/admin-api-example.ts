/**
 * Example admin API responses for documentation.
 *
 * These constants are rendered on the admin API docs page. A test validates
 * that calling toAdminListing() with the same inputs produces matching
 * output, so a shape change will break the test and force an update.
 */

import { toAdminListing } from "#routes/admin/api.ts";
import {
  ATTENDEE_CREATE_ONLY_FIELDS,
  ATTENDEE_WRITE_FIELDS,
} from "#routes/admin/api-attendee-body.ts";
import type { AdminApiAttendee } from "#routes/admin/api-attendees.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { reviewListExtras } from "#shared/admin-api-reviews.ts";
import { API_EXAMPLE_LISTING } from "#shared/api-example.ts";
import { type SnakeCased, snakeCaseKeys } from "#shared/column-names.ts";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { withoutKeys } from "#shared/fp-records.ts";
import { ATTENDEE_FEATURE_KEYS } from "#shared/records/attendee-answer-keys.ts";
import type {
  CreateListingBody,
  UpdateListingBody,
} from "#shared/records/listing-body.ts";
import { LISTING_FIELDS } from "#shared/records/listing-fields.ts";
import {
  featureClosedKeys,
  fieldOfKey,
  type WriteAccess,
} from "#shared/rest/field-specs.ts";
import type { AdminListing } from "#types";
import { attributeDocs } from "./admin-api-example/attributes.ts";
import {
  crudDocsFor,
  type DocsView,
  docKeysOf,
  type EndpointDoc,
  json,
  recordDocsFor,
  shownFor,
} from "./admin-api-example/endpoint-doc.ts";
import { EXTERNAL_SOURCE_ENDPOINTS } from "./admin-api-example/external-sources.ts";
import { extraFieldDocs } from "./admin-api-example/field-docs.ts";
import { IMAGE_ENDPOINTS } from "./admin-api-example/images.ts";
import { publicApiEndpoints } from "./admin-api-example/public.ts";
import { QUESTION_ENDPOINTS } from "./admin-api-example/questions.ts";
import {
  ATTENDEE_STATUS_DOCS,
  CATEGORY_DOCS,
  GROUP_DOCS,
  HOLIDAY_DOCS,
  REDIRECT_DOCS,
  REVIEW_DOCS,
} from "./admin-api-example/records.ts";
import { SERVICING_ENDPOINTS } from "./admin-api-example/servicing.ts";
import { settingsDocs } from "./admin-api-example/settings.ts";
import { sitePageEndpoints } from "./admin-api-example/site-pages.ts";
import { warehouseDocs } from "./admin-api-example/warehouse.ts";

/** The running totals a listing carries. Only a booking can move them, so a
 * listing that was just created has none of each. */
export const BOOKING_TOTAL_FIELDS = [
  "attendee_count",
  "cost",
  "income",
  "profit",
  "tickets_count",
];

/** The example listing, exactly as the admin endpoints answer with it. It
 * adds the ids of the groups and categories it is in and the attribute options
 * it selects. The example is in none of them. */
export const ADMIN_API_EXAMPLE_ADMIN_LISTING: SnakeCased<AdminListing> & {
  attribute_option_ids: number[];
  category_ids: number[];
  group_ids: number[];
} = {
  ...snakeCaseKeys(toAdminListing(API_EXAMPLE_LISTING)),
  attribute_option_ids: [],
  category_ids: [],
  group_ids: [],
};

/** Example create request body */
const ADMIN_API_CREATE_BODY = {
  can_pay_more: true,
  closes_at: "2025-08-19T17:00:00.000Z",
  // Written in the form storage reads back, so the create answer below can
  // show the same string the caller sent.
  date: "2025-08-20T10:00:00.000Z",
  description:
    "A hands-on workshop covering watercolours and sketching techniques.",
  fields: "email",
  hidden: false,
  listing_type: "standard",
  location: "Village Hall",
  max_attendees: 20,
  max_price: 3000,
  max_quantity: 4,
  min_quantity: 1,
  name: "Summer Workshop",
  non_transferable: true,
  thank_you_url: "https://example.com/thanks",
  unit_price: 1500,
  webhook_url: "https://example.com/webhook",
} satisfies CreateListingBody;

/** Example update request body */
const ADMIN_API_UPDATE_BODY = {
  location: "Main Hall",
  max_attendees: 30,
  name: "Summer Workshop (Updated)",
} satisfies UpdateListingBody;

/** Shared contact fields and creation instant for the example attendee booking. */
const ATTENDEE_CONTACT = {
  address: "12 Main Street, Springfield",
  created: "2026-06-01T09:00:00.000Z",
  email: "jane@example.com",
  name: "Jane Doe",
  phone: "+1 555 0123",
  special_instructions: "Vegetarian",
};

/** The create body a caller copies: one booking line on a standard listing,
 * with the attendee's contact fields and the status by name. The line carries
 * an agreed per-unit `price` (minor units), the body records a `payment`
 * already received, and a named `adjustment` bills the delivery. A `taxable`
 * adjustment counts in the order's tax. `answers` names the chosen option
 * or the free text and its booking row. All amounts are minor units. An
 * optional `created` stamps the business time the booking happened, for a
 * phone booking taken on an earlier day. When absent, the booking is stamped
 * now. */
const ADMIN_API_ATTENDEE_CREATE_BODY = {
  ...ATTENDEE_CONTACT,
  adjustments: [{ amount: 250, description: "Delivery", taxable: true }],
  answers: [
    { answerId: 3, questionId: 2 },
    { freeText: "Vegetarian", questionId: 5 },
    {
      freeText: "Blue badge",
      line: { listing_id: 4, ticket: 0 },
      questionId: 6,
    },
  ],
  lines: [{ listingId: 4, price: 4500, quantity: 2 }],
  payments: [{ amount: 9000 }],
  status: "Confirmed",
};

/** The body an attendee update carries: every field is optional, and a field
 * the body leaves out keeps its stored value. Payments and adjustments are the
 * complete lists, so the example repeats the create's payment and adds one. */
const ADMIN_API_ATTENDEE_UPDATE_BODY = {
  adjustments: [{ amount: 250, description: "Delivery" }],
  payments: [{ amount: 9000 }, { amount: 1500 }],
  phone: "+1 555 0199",
  status: "Paid",
};

/** Example attendee booking row, exactly as the attendees endpoint answers
 * with it: the decrypted roster row minus the sealed PII blob and its blind
 * index. A standard listing holds no booking date, so both span fields are
 * null. A daily listing carries its booked day number instead. */
const ADMIN_API_EXAMPLE_ATTENDEE = {
  ...ATTENDEE_CONTACT,
  attachment_downloads: 0,
  // A count of the line's admitted tickets, 0 up to quantity: one of two in.
  checked_in: 1,
  date: null,
  email_owed: 0,
  email_pending: 0,
  end_date: null,
  id: 7,
  kind: "attendee",
  lat: "",
  listing_id: 4,
  lng: "",
  package_group_id: 0,
  payment_id: "pi_3Qx1aB2c",
  price_paid: "5000",
  quantity: 2,
  refunded: false,
  remaining_balance: 0,
  split_logistics_agents: false,
  status_id: 3,
  ticket_token: "tok_9f3c7a1b",
  webhooks_pending: 0,
} satisfies AdminApiAttendee;

/** The booking window a listing gets when its create body says nothing. */
const LISTING_DEFAULT_DAYS_AFTER = fieldOfKey(
  LISTING_FIELDS,
  "maximumDaysAfter",
).default;

/** The documented path of one listing custom route. */
const listingCustom = (
  customKey: keyof typeof ADMIN_API_RESOURCES.listings.custom,
): string => {
  const custom = ADMIN_API_RESOURCES.listings.custom[customKey];
  return `/api/admin/${ADMIN_API_RESOURCES.listings.path}/${custom.subpath}`;
};

/** The example attendee as one site answers with it: without each key whose
 *  feature is off. */
const attendeeExample = (access: WriteAccess): Record<string, unknown> =>
  withoutKeys(
    new Set(featureClosedKeys(ATTENDEE_FEATURE_KEYS, access.features)),
  )(ADMIN_API_EXAMPLE_ATTENDEE);

/** The fields of the two attendee writes. */
const ATTENDEE_FIELD_DOCS = extraFieldDocs(ATTENDEE_WRITE_FIELDS);

/** The answer of an attendee write: the stored attendee row. */
const attendeeAnswer = (access: WriteAccess) =>
  json({ attendee: attendeeExample(access) });

/** The documented listing routes. Each listing answer leaves out the keys
 *  whose feature is off, as the server does. */
const listingDocs = (access: WriteAccess): EndpointDoc[] => {
  const crudDocs = crudDocsFor(access);
  const { hidden } = docKeysOf(ADMIN_API_RESOURCES.listings, access);
  const listing = withoutKeys(hidden)(ADMIN_API_EXAMPLE_ADMIN_LISTING);
  return [
    ...crudDocs({
      createBody: ADMIN_API_CREATE_BODY,
      desc: [
        "List all listings with attendee counts",
        "Get a single listing by ID",
        "Create a new listing",
        "Update a listing (all fields optional)",
        "Delete a listing (requires name confirmation)",
      ],
      entry: ADMIN_API_RESOURCES.listings,
      example: ADMIN_API_EXAMPLE_ADMIN_LISTING,
      freshRecord: Object.fromEntries(
        BOOKING_TOTAL_FIELDS.map((field) => [field, 0]),
      ),
      listExtras: { admin_level: "owner", features: access.features },
      // What a listing gets when the create body does not say. Both come from
      // the stored column defaults, so the documentation cannot drift from them.
      newRecordDefaults: {
        bookable_days: [...VALID_DAY_NAMES],
        maximum_days_after: LISTING_DEFAULT_DAYS_AFTER,
      },
      updateBody: ADMIN_API_UPDATE_BODY,
    }),
    {
      description: "Deactivate a listing",
      method: "POST",
      path: listingCustom("deactivate"),
      response: json({
        listing: { ...listing, active: false },
      }),
    },
    {
      description: "Reactivate a deactivated listing",
      method: "POST",
      path: listingCustom("reactivate"),
      response: json({
        listing: { ...listing, active: true },
      }),
    },
    {
      description:
        "List the attendees booked on a listing. checked_in counts the tickets on each line that the doors admitted, from 0 up to quantity.",
      method: "GET",
      path: listingCustom("attendees"),
      response: json({ attendees: [attendeeExample(access)] }),
    },
  ];
};

/** Every documented admin route, as one viewer of one site sees the docs.
 *  A resource whose feature is off has no routes here. */
const adminApiEndpoints = (view: DocsView): EndpointDoc[] => {
  const { access } = view;
  const shown = shownFor(view);
  const recordDocs = recordDocsFor(access);
  return [
    ...shown(ADMIN_API_RESOURCES.attributes, attributeDocs(access)),
    ...shown(
      ADMIN_API_RESOURCES.categories,
      recordDocs("categories", "a category", CATEGORY_DOCS),
    ),
    ...listingDocs(access),
    ...recordDocs("groups", "a group", GROUP_DOCS),
    ...recordDocs("holidays", "a holiday", HOLIDAY_DOCS, "owner"),
    ...recordDocs("redirects", "a redirect", REDIRECT_DOCS, "owner"),
    ...recordDocs(
      "attendee-statuses",
      "an attendee status",
      ATTENDEE_STATUS_DOCS,
      "owner",
    ),
    {
      description:
        "Create a booking. The answer is the stored attendee row. In answers, send { questionId, answerId } for a choice or { questionId, freeText } for free text. For a listing or ticket answer, add a line object with listing_id and ticket, which is 0 for a listing answer or the zero-based ticket number. Copy the line from the question's bookings endpoint, or add parent_listing_id, package_group_id, and start_at as needed to name one booked row. The create never emails the buyer; a caller-chosen ticketToken makes a retry a no-op. Set notifications to false for an imported booking: it owes no email and fires no webhook. When notifications is absent, the booking owes its email and fires the listing's webhooks. The body can name an external_source_id and an external_id, both or neither. The attendee and its link then save in one transaction, and a retry with the same external_id answers with the stored attendee. This needs the external sources feature. An optional created stamps the business time the booking happened. An adjustment with taxable: true is a charge that the tax counts, such as delivery. An update refuses taxable.",
      fields: ATTENDEE_FIELD_DOCS.create,
      method: "POST",
      path: "/api/admin/attendees",
      request: json(ADMIN_API_ATTENDEE_CREATE_BODY),
      response: attendeeAnswer(access),
    },
    {
      description: `Update a booking. Every field is optional, and a field the body leaves out keeps its stored value. Listing and ticket answers change only the rows and tickets named in answers. An empty freeText clears that answer. If you send booking answers, they replace the answers to questions the booking asks now. An empty answers list clears those booking answers only. lines is the complete set of booking lines, and a stored line that no line names is removed. A removed line takes its answers with it, so the update refuses to remove a line that holds answers unless deleteRemovedAnswers is true. payments and adjustments are the complete lists, in the create's shape: a receipt that is already stored adds nothing, and a receipt already stored as different money is refused. A line change moves no money. An update refuses these fields: ${ATTENDEE_CREATE_ONLY_FIELDS.join(", ")}.`,
      fields: ATTENDEE_FIELD_DOCS.update,
      method: "PUT",
      path: "/api/admin/attendees/:attendeeId",
      request: json(ADMIN_API_ATTENDEE_UPDATE_BODY),
      response: attendeeAnswer(access),
    },
    ...shown(ADMIN_API_RESOURCES["service-events"], SERVICING_ENDPOINTS),
    ...shown(ADMIN_API_RESOURCES.questions, QUESTION_ENDPOINTS),
    ...shown(
      ADMIN_API_RESOURCES["site-pages"],
      sitePageEndpoints(view.features),
    ),
    ...shown(
      ADMIN_API_RESOURCES["external-sources"],
      EXTERNAL_SOURCE_ENDPOINTS,
    ),
    ...warehouseDocs(view),
    ...settingsDocs(),
    ...IMAGE_ENDPOINTS,
    ...recordDocs("reviews", "a review", {
      ...REVIEW_DOCS,
      listExtras: reviewListExtras(
        !access.locks.nonOwner,
        view.features.externalSources,
      ),
    }).map((doc) =>
      doc.method === "POST"
        ? {
            ...doc,
            description:
              "Create a review. With External sources on, the owner can send external_source_id and external_id together to link the review to its source.",
          }
        : doc,
    ),
    {
      description:
        "List the records a review or an image can link to: listings, groups, news posts, pages, and (for staff when warehouse is on) stock items and stock locations.",
      method: "GET",
      path: "/api/admin/item-links",
      response: json({
        "item-links": [
          { active: true, id: 1, label: "Summer Workshop", type: "listing" },
        ],
      }),
    },
  ];
};

/** Both documented route sets (public and admin) for one viewer of one site. */
export const apiDocs = (
  view: DocsView,
): { admin: EndpointDoc[]; public: EndpointDoc[] } => ({
  admin: adminApiEndpoints(view),
  public: publicApiEndpoints(view.features),
});
