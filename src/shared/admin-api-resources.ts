// effects: pure
/**
 * The one admin JSON API contract: per resource, the URL path, the response
 * envelope keys, and valibot schemas for every wire shape. The CLI client and
 * the tests read this table. No side can disagree with another about a path
 * or a shape (#2502).
 *
 * Types derive from the schemas with v.InferOutput — the schemas are the one
 * vocabulary for the wire shapes. The client validates every response against
 * them before it returns it.
 */

import * as v from "valibot";

import {
  QuestionAnswerLevelSchema,
  QuestionDisplayTypeSchema,
} from "#db/question-types.ts";
import {
  CreateExternalLinkBodySchema,
  ExternalSourceLinkRowSchema,
  ExternalSourceRowSchema,
} from "#shared/admin-api-external-sources.ts";
import {
  CreateImageBodySchema,
  ImageRowSchema,
  UpdateImageBodySchema,
} from "#shared/admin-api-images.ts";
import {
  ItemLinkOptionSchema,
  ItemLinksAnswerSchema,
} from "#shared/admin-api-item-links.ts";
import {
  CreateReviewBodySchema,
  ReviewRowSchema,
  UpdateReviewBodySchema,
} from "#shared/admin-api-reviews.ts";
import {
  CreateSitePageBodySchema,
  FIXED_PAGE_ROUTES,
  SitePageRowSchema,
  UpdateSitePageBodySchema,
} from "#shared/admin-api-site-pages.ts";
import {
  StockItemRowSchema,
  StockLocationRowSchema,
  stockItemApi,
  stockLocationApi,
} from "#shared/admin-api-stock.ts";
import { resourceTableRow } from "#shared/admin-api-table-row.ts";
import type { AdminFeatureKey } from "#shared/admin-features.ts";
import { ATTRIBUTE_FIELDS } from "#shared/records/attribute-fields.ts";
import {
  CategoryRowSchema,
  categoryApi,
} from "#shared/records/category-body.ts";
import { EXTERNAL_SOURCE_FIELDS } from "#shared/records/external-source-fields.ts";
import {
  CreateGroupBodySchema,
  UpdateGroupBodySchema,
} from "#shared/records/group-body.ts";
import { HOLIDAY_FIELDS } from "#shared/records/holiday-fields.ts";
import {
  CreateListingBodySchema,
  UpdateListingBodySchema,
} from "#shared/records/listing-body.ts";
import { QUESTION_FIELDS } from "#shared/records/question-fields.ts";
import { REDIRECT_FIELDS } from "#shared/records/redirect-fields.ts";
import { STATUS_FIELDS } from "#shared/records/status-fields.ts";
import {
  type ApiBody,
  apiBodyPair,
  type BodyField,
  fieldViews,
  idRow,
} from "#shared/rest/api-body-fields.ts";
import type { FieldSpecs } from "#shared/rest/field-specs.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";

/* ===========================================================================
 * Row schemas — the shapes the JSON API answers with. The client validates
 * the fields its callers read. The server owns the rest of each row, so the
 * row schemas stay open (looseObject) and small.
 * =========================================================================== */

/** The identity fields every admin API row carries: the server-owned id and
 *  the display name. */
const IdNameRow = {
  id: v.number(),
  name: v.string(),
};

/** The id-and-text pair a choice option row and a question row both carry. */
const IdTextRow = {
  id: v.number(),
  text: v.string(),
};

/** One choice option as the admin API answers with it: the server-owned id
 *  and its text. */
const OptionRowSchema = v.looseObject({ ...IdTextRow });

/** One answer as the admin API answers with it: its text and the stored
 *  selection total the question page shows ("Times selected"). The server owns
 *  the rest of the stored row. */
const AnswerRowSchema = v.looseObject({
  ...IdTextRow,
  times_selected: v.number(),
});

export const AttributeRowSchema = v.looseObject({
  ...IdNameRow,
  options: v.array(OptionRowSchema),
});

export type AdminApiAttribute = v.InferOutput<typeof AttributeRowSchema>;

/** One question as the admin API answers with it. The row holds the decrypted
 *  text, the display type, the answer level, the assign-all switch, and the
 *  answers in display order. Each answer carries its selection total. A
 *  question's display name is its text, so the row has no separate name. */
export const QuestionRowSchema = v.looseObject({
  answer_level: QuestionAnswerLevelSchema,
  answers: v.array(AnswerRowSchema),
  assign_all: v.boolean(),
  display_type: QuestionDisplayTypeSchema,
  ...IdTextRow,
});

export const GroupRowSchema = v.looseObject({
  ...IdNameRow,
  is_package: v.boolean(),
});

export type AdminApiGroup = v.InferOutput<typeof GroupRowSchema>;

/** One field list's API shapes from its wire views: its write bodies, and
 *  its row with the server-owned id. `rowView` names the view the row reads.
 *  The row schema stays open, because the server owns the rest of the stored
 *  row. */
const fieldResource = <
  const Views extends Record<string, BodyField>,
  View extends keyof BodyField,
>(
  views: Views,
  rowView: View,
) => ({
  bodies: apiBodyPair(views),
  row: idRow(fieldViews(views, rowView)),
});

/** The two write bodies one field list declares. */
const fieldBodySchemas = <const Fields extends FieldSpecs>(fields: Fields) => {
  const bodies = apiBodyPair(apiFieldsOf(fields));
  return { createBodySchema: bodies.create, updateBodySchema: bodies.update };
};

/** One field list and the two write bodies it declares. The docs and the
 *  closed keys read the list, so the docs need the access of the viewer. */
const fieldBodies = <const Fields extends FieldSpecs>(fields: Fields) => ({
  ...fieldBodySchemas(fields),
  fields,
});

export const HolidayRowSchema = idRow(
  fieldViews(apiFieldsOf(HOLIDAY_FIELDS), "create"),
);
/** @unread-fields external-output: jsonResponse serialises the complete holiday row. */
export type AdminApiHoliday = v.InferOutput<typeof HolidayRowSchema>;

const redirectRow = idRow(fieldViews(apiFieldsOf(REDIRECT_FIELDS), "create"));

const OptionalIdList = v.optional(v.array(v.number()));

/** One listing as the admin API answers with it: the fields the client's
 *  callers read. The server owns the rest of the stored row. */
export const ListingRowSchema = v.looseObject({
  ...IdNameRow,
  category_ids: OptionalIdList,
  group_ids: OptionalIdList,
  slug: v.string(),
});

/** The three flags and the reservation amount of an attendee status answer
 *  the stored-column defaults (off, "0") when a create leaves them out. The
 *  row reads the update view, so it requires no flag. */
const attendeeStatusApi = fieldResource(apiFieldsOf(STATUS_FIELDS), "update");
export const AttendeeStatusRowSchema = attendeeStatusApi.row;
export type AdminApiCreateAttendeeStatusBody = ApiBody<
  typeof attendeeStatusApi.bodies.create
>;
/** @unread-fields external-output: jsonResponse serialises the complete attendee-status row. */
export type AdminApiAttendeeStatus = v.InferOutput<
  typeof AttendeeStatusRowSchema
>;

/** One attendee booking row as the admin API answers with it. The row schema
 *  stays open — the server owns the rest of the stored row. */
export const AttendeeRowSchema = v.looseObject({
  id: v.number(),
  listing_id: v.number(),
  name: v.string(),
  quantity: v.number(),
});

/* ===========================================================================
 * Request body schemas — the shapes a caller sends. Group and listing
 * bodies come from `#shared/records/*-body.ts`, the lists the server reads.
 * =========================================================================== */

/** One choice option's write body, on the attribute-option and answer
 *  surfaces alike. The server parses the same shape for the option's create
 *  and its update. */
export const OptionBodySchema = v.object({ text: v.string() });
/** A question create requires the text and the display type, the same two
 *  fields the question form requires. The assign-all switch is optional and
 *  defaults to off. The answer level is optional and defaults to booking.
 *  The docs of a question and of a source read these body
 *  schemas, because the docs of both do not know the viewer. */
const questionApi = fieldBodySchemas(QUESTION_FIELDS);
export type AdminApiCreateQuestionBody = ApiBody<
  typeof questionApi.createBodySchema
>;
export type AdminApiUpdateQuestionBody = ApiBody<
  typeof questionApi.updateBodySchema
>;

/** A source create requires its name and its URL pattern. */
const externalSourceApi = fieldBodySchemas(EXTERNAL_SOURCE_FIELDS);
export type AdminApiCreateExternalSourceBody = ApiBody<
  typeof externalSourceApi.createBodySchema
>;

/* ===========================================================================
 * The delete contract — one shape for every confirmed delete, root or child.
 * =========================================================================== */

/** The body every confirmed delete carries: the resource's current display
 *  name, so a delete cannot hit the wrong row. */
export const DeleteBodySchema = v.object({
  confirm_identifier: v.string(),
});
/** @unread-fields dynamic-read: Delete routes read confirm_identifier by key off the JSON body. */
export type AdminApiDeleteBody = v.InferOutput<typeof DeleteBodySchema>;

/** The answer every confirmed delete carries. */
export const DeleteAnswerSchema = v.looseObject({ status: v.string() });
/** @unread-fields external-output: jsonResponse serialises the delete response body for callers. */
export type AdminApiDeleteAnswer = v.InferOutput<typeof DeleteAnswerSchema>;

/* ===========================================================================
 * The resource table.
 * =========================================================================== */

/** One nested CRUD surface under its parent resource, such as an attribute's
 *  options. The parent envelope (`responseSchema`) is what the child's write
 *  answers with — an option write answers with the whole attribute. */
export type AdminApiChild = {
  /** The child's write body. The server parses the same shape for the
   *  child's create and its update. Absent: the server is the validator. */
  bodySchema?: v.GenericSchema;
  /** The child's own id param in its update and delete routes: "optionId". */
  idParam: string;
  /** The child's URL segment under the parent's id segment: "options". */
  path: string;
  responseSchema: v.GenericSchema;
};

/** The id param a resource's routes use: the label lowercased plus "Id"
 *  ("Attribute" answers "attributeId"). */
export const adminApiIdParam = (label: string, idParam?: string): string =>
  idParam ?? `${label.toLowerCase()}Id`;

/** Whether a custom route's subpath names the resource's id param. A route
 *  without it ("lookup", "contact") is not about one row, so a call passes no
 *  id. */
export const adminApiCustomRouteTakesId = (
  entry: Pick<AdminApiResource, "label" | "idParam">,
  route: Pick<AdminApiCustomRoute, "subpath">,
): boolean =>
  route.subpath.includes(`:${adminApiIdParam(entry.label, entry.idParam)}`);

/** A server-side custom route declared for the docs and the route keys. */
export type AdminApiCustomRoute = {
  method: "DELETE" | "GET" | "POST" | "PUT";
  /** The URL segment under the resource root, including the id param. */
  subpath: string;
};

/** Which of the five standard routes a resource serves. Absent means all five
 *  (list, get, create, update, delete). A create-only surface declares only
 *  the routes it answers. The route table, the CLI, and the docs then never
 *  offer a path the server 404s.
 *
 *  @unread-fields schema-driven: adminApiServes and CLI read entry.serves[verb] by key. */
export type AdminApiServes = {
  create?: boolean;
  delete?: boolean;
  get?: boolean;
  list?: boolean;
  update?: boolean;
};

/** Whether a resource serves a standard route. A `serves` declaration lists
 *  the routes the server answers. No declaration means all five routes. */
export const adminApiServes = (
  entry: Pick<AdminApiResource, "serves">,
  verb: keyof AdminApiServes,
): boolean => entry.serves === undefined || entry.serves[verb] === true;

export type AdminApiResource = {
  children?: Record<string, AdminApiChild>;
  /** Server-side custom routes. A custom route must not shadow a standard verb. */
  custom?: Record<string, AdminApiCustomRoute>;
  createBodySchema?: v.GenericSchema;
  /** The admin feature that owns the resource. While the feature is off, every
   *  route of the resource answers its refusal, and the docs leave it out. */
  feature?: AdminFeatureKey;
  /** The write fields of a resource whose only write keys are its field list. */
  fields?: FieldSpecs;
  /** The id param this resource's routes use. A resource whose display label
   *  does not name its route param sets this. */
  idParam?: string;
  /** The display name the server logs and confirms with ("Attribute"). The
   *  single-envelope key and, without an override, the id param name derive
   *  from it lowercased. */
  label: string;
  /** Absent on a create-only resource that serves no collection route. */
  listSchema?: v.GenericSchema;
  path: string;
  /** The standard routes the resource serves, all five when absent. */
  serves?: AdminApiServes;
  singleSchema: v.GenericSchema;
  updateBodySchema?: v.GenericSchema;
};

const attributeTableRow = resourceTableRow(
  "Attribute",
  "attributes",
  AttributeRowSchema,
);

export const ADMIN_API_RESOURCES = {
  "attendee-statuses": {
    createBodySchema: attendeeStatusApi.bodies.create,
    ...resourceTableRow("Status", "attendee-statuses", AttendeeStatusRowSchema),
    updateBodySchema: attendeeStatusApi.bodies.update,
  },
  attendees: {
    idParam: "attendeeId",
    // The create and the update are the standard routes this surface serves.
    // A booking needs the server's full validation, so the table declares no
    // client body schema. The server owns the request shape.
    label: "Customer",
    path: "attendees",
    serves: { create: true, update: true },
    singleSchema: v.looseObject({ attendee: AttendeeRowSchema }),
  },
  attributes: {
    children: {
      options: {
        bodySchema: OptionBodySchema,
        idParam: "optionId",
        path: "options",
        responseSchema: attributeTableRow.singleSchema,
      },
    },
    feature: "attributes",
    ...attributeTableRow,
    ...fieldBodies(ATTRIBUTE_FIELDS),
  },
  categories: {
    ...categoryApi,
    ...resourceTableRow("Category", "categories", CategoryRowSchema),
  },
  "external-sources": {
    children: {
      links: {
        bodySchema: CreateExternalLinkBodySchema,
        idParam: "linkId",
        path: "links",
        responseSchema: v.looseObject({
          link: ExternalSourceLinkRowSchema,
        }),
      },
    },
    // The read of one source's links, which a filter narrows by external id
    // or by the record they point at.
    custom: {
      // The read of every source's links for one record, then the read of one
      // source's links. The literal paths win over the id segment.
      linkLookup: { method: "GET", subpath: "lookup" },
      linkSearch: { method: "GET", subpath: "links" },
      links: { method: "GET", subpath: ":sourceId/links" },
    },
    feature: "externalSources",
    ...externalSourceApi,
    ...resourceTableRow("Source", "external-sources", ExternalSourceRowSchema),
  },
  groups: {
    createBodySchema: CreateGroupBodySchema,
    ...resourceTableRow("Group", "groups", GroupRowSchema),
    updateBodySchema: UpdateGroupBodySchema,
  },
  holidays: {
    ...fieldBodies(HOLIDAY_FIELDS),
    ...resourceTableRow("Holiday", "holidays", HolidayRowSchema),
  },
  images: {
    createBodySchema: CreateImageBodySchema,
    ...resourceTableRow("Image", "images", ImageRowSchema),
    listSchema: v.looseObject({
      images: v.array(ImageRowSchema),
      storage_enabled: v.optional(v.boolean()),
    }),
    updateBodySchema: UpdateImageBodySchema,
  },
  "item-links": {
    label: "Item link",
    listSchema: ItemLinksAnswerSchema,
    path: "item-links",
    serves: { list: true },
    singleSchema: v.looseObject({ itemLink: ItemLinkOptionSchema }),
  },
  listings: {
    createBodySchema: CreateListingBodySchema,
    /* jscpd:ignore-start -- declarative custom API subpath table */
    custom: {
      attendees: {
        method: "GET",
        subpath: ":listingId/attendees",
      },
      deactivate: {
        method: "POST",
        subpath: ":listingId/deactivate",
      },
      reactivate: {
        method: "POST",
        subpath: ":listingId/reactivate",
      },
    },
    /* jscpd:ignore-end */
    ...resourceTableRow("Listing", "listings", ListingRowSchema),
    /** The list answer carries the site currency beside the rows. */
    listSchema: v.looseObject({
      currency: v.optional(v.string()),
      listings: v.array(ListingRowSchema),
    }),
    updateBodySchema: UpdateListingBodySchema,
  },
  questions: {
    children: {
      answers: {
        bodySchema: OptionBodySchema,
        idParam: "answerId",
        path: "answers",
        responseSchema: v.looseObject({ question: QuestionRowSchema }),
      },
    },
    custom: {
      // The bookings that answered the question: the read side of the
      // attendee-answers link, newest booking first.
      bookings: { method: "GET", subpath: ":questionId/bookings" },
    },
    feature: "questions",
    ...questionApi,
    ...resourceTableRow("Question", "questions", QuestionRowSchema),
  },
  redirects: {
    ...fieldBodies(REDIRECT_FIELDS),
    ...resourceTableRow("Redirect", "redirects", redirectRow),
    // An operator adds and deletes a redirect. Nothing reads or edits one by
    // its id.
    serves: { create: true, delete: true, list: true },
  },
  reviews: {
    createBodySchema: CreateReviewBodySchema,
    ...resourceTableRow("Review", "reviews", ReviewRowSchema),
    updateBodySchema: UpdateReviewBodySchema,
  },
  "site-pages": {
    createBodySchema: CreateSitePageBodySchema,
    custom: FIXED_PAGE_ROUTES,
    feature: "site",
    ...resourceTableRow("Page", "site-pages", SitePageRowSchema),
    updateBodySchema: UpdateSitePageBodySchema,
  },
  "stock-items": {
    ...stockItemApi,
    ...resourceTableRow("Item", "stock-items", StockItemRowSchema),
  },
  "stock-locations": {
    ...stockLocationApi,
    ...resourceTableRow("Location", "stock-locations", StockLocationRowSchema),
  },
} as const satisfies Record<string, AdminApiResource>;

export type AdminApiResourceName = keyof typeof ADMIN_API_RESOURCES;
