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
  CreateAttendeeBodySchema,
  UpdateAttendeeBodySchema,
} from "#features/attendees/api-schema.ts";
import { ATTRIBUTE_FIELDS } from "#features/attributes/fields.ts";
import {
  CategoryRowSchema,
  categoryApi,
} from "#features/categories/api-schema.ts";
import {
  CreateExternalLinkBodySchema,
  EXTERNAL_SOURCE_CUSTOM_ROUTES,
  ExternalSourceLinkRowSchema,
  ExternalSourceRowSchema,
  UpdateExternalLinkBodySchema,
} from "#features/external-sources/api-schema.ts";
import { EXTERNAL_SOURCE_FIELDS } from "#features/external-sources/fields.ts";
import { groupApi } from "#features/groups/api-schema.ts";
import { HOLIDAY_FIELDS } from "#features/holidays/fields.ts";
import {
  CreateImageBodySchema,
  ImageRowSchema,
  UpdateImageBodySchema,
} from "#features/images/api-schema.ts";
import {
  IdTextFields,
  QUESTION_CUSTOM_ROUTES,
  QuestionRowSchema,
  questionApi,
} from "#features/questions/api-schema.ts";
import { REDIRECT_FIELDS } from "#features/redirects/fields.ts";
import {
  CreateReviewBodySchema,
  ReviewListSchema,
  ReviewRowSchema,
  UpdateReviewBodySchema,
} from "#features/reviews/api-schema.ts";
import { servicingApiResources } from "#features/servicing/api-schema.ts";
import { settingsApiResource } from "#features/settings/api-schema.ts";
import { sitePagesApiResource } from "#features/site-pages/api-schema.ts";
import { STATUS_FIELDS } from "#features/statuses/fields.ts";
import { stockApiResources } from "#features/stock/api-schema.ts";
import type { DeleteBodySchema } from "#shared/admin-api-delete.ts";
import {
  ItemLinkOptionSchema,
  ItemLinksAnswerSchema,
} from "#shared/admin-api-item-links.ts";
import { resourceTableRow } from "#shared/admin-api-table-row.ts";
import type { AdminFeatureKey } from "#shared/admin-features.ts";
import {
  CreateListingBodySchema,
  UpdateListingBodySchema,
} from "#shared/records/listing-body.ts";
import {
  LISTING_FIELDS,
  LISTING_WRITE_KEYS,
} from "#shared/records/listing-fields.ts";
import {
  type ApiBody,
  apiBodyPair,
  type BodyField,
  fieldViews,
  idRow,
} from "#shared/rest/api-body-fields.ts";
import {
  FIELD_FEATURES,
  type FieldSpecs,
  type KeyAccess,
} from "#shared/rest/field-specs.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import { requiredTextSchema } from "#shared/validation/string.ts";
import { AdminLevelSchema } from "#types";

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

/** One choice option as the admin API answers with it: the server-owned id
 *  and its text. */
const OptionRowSchema = v.looseObject(IdTextFields);

export const AttributeRowSchema = v.looseObject({
  ...IdNameRow,
  options: v.array(OptionRowSchema),
});

export type AdminApiAttribute = v.InferOutput<typeof AttributeRowSchema>;

const OptionalIdList = v.optional(v.array(v.number()));

export const GroupRowSchema = v.looseObject({
  ...IdNameRow,
  category_ids: OptionalIdList,
  is_package: v.boolean(),
});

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
export type AdminApiHoliday = v.InferOutput<typeof HolidayRowSchema>;

const redirectRow = idRow(fieldViews(apiFieldsOf(REDIRECT_FIELDS), "create"));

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
export const OptionBodySchema = v.strictObject({
  text: requiredTextSchema("text is required"),
});

/** A source create requires its name and its URL pattern. */
const externalSourceApi = fieldBodySchemas(EXTERNAL_SOURCE_FIELDS);
export type AdminApiCreateExternalSourceBody = ApiBody<
  typeof externalSourceApi.createBodySchema
>;

export type AdminApiDeleteBody = v.InferOutput<typeof DeleteBodySchema>;

/** The answer every confirmed delete carries. */
export const DeleteAnswerSchema = v.looseObject({ status: v.string() });
/** @unread-fields external-output: jsonResponse serialises the delete response body. */
export type AdminApiDeleteAnswer = v.InferOutput<typeof DeleteAnswerSchema>;

/* ===========================================================================
 * The resource table.
 * =========================================================================== */

/** One nested CRUD surface and the response schema for its writes. */
export type AdminApiChild = {
  /** An absent body schema leaves validation to the server for that verb. */
  createBodySchema?: v.GenericSchema;
  /** A child can require more than its current name to detach it. */
  deleteBodySchema?: v.GenericSchema;
  /** The child's own id param in its update and delete routes: "optionId". */
  idParam: string;
  /** The child's URL segment under the parent's id segment: "options". */
  path: string;
  responseSchema: v.GenericSchema;
  updateBodySchema?: v.GenericSchema;
};

/** The id param a resource's routes use: the label lowercased plus "Id"
 *  ("Attribute" answers "attributeId"). */
export const adminApiIdParam = (label: string, idParam?: string): string =>
  idParam === undefined ? `${label.toLowerCase()}Id` : idParam;

/** Whether a custom route's subpath names the resource's id param. A route
 *  without it ("lookup", "contact") is not about one row, so a call passes no
 *  id. */
export const adminApiCustomRouteTakesId = (
  entry: Pick<AdminApiResource, "label" | "idParam">,
  route: Pick<AdminApiCustomRoute, "subpath">,
): boolean =>
  route.subpath.includes(`:${adminApiIdParam(entry.label, entry.idParam)}`);

/** A custom route and the wire schemas that it declares. */
export type AdminApiCustomRoute = {
  bodySchema?: v.GenericSchema;
  method: "DELETE" | "GET" | "POST" | "PUT";
  responseSchema: v.GenericSchema;
  /** The URL segment under the resource root, including the id param. */
  subpath: string;
};

/** Which of the five standard routes a resource serves. Absent means all five
 *  (list, get, create, update, delete). A create-only surface declares only
 *  the routes it answers. The route table, the CLI, and the docs then never
 *  offer a path the server 404s.
 *
 *  @unread-fields schema-driven: adminApiServes and CLI read entry.serves[verb]. */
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
  /** Write access rules when the resource gates keys outside `fields`. Defaults
   *  to `fields` when absent. */
  access?: readonly KeyAccess[];
  children?: Record<string, AdminApiChild>;
  /** Server-side custom routes. A custom route must not shadow a standard verb. */
  custom?: Record<string, AdminApiCustomRoute>;
  createBodySchema?: v.GenericSchema;
  /** The admin feature that owns the resource. While the feature is off, every
   *  route of the resource answers its refusal, and the docs leave it out. */
  feature?: AdminFeatureKey;
  /** The declared write fields of the resource. Body schema keys outside this
   *  list are derived directly from `createBodySchema` and `updateBodySchema`. */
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
  /** Keys an update always refuses to go without when `updateBodySchema` leaves
   *  them optional so absence answers 409 conflict instead of 400. */
  updateRequiredKeys?: readonly string[];
};

const attributeTableRow = resourceTableRow(
  "Attribute",
  "attributes",
  AttributeRowSchema,
);

const listingSingleResponse = v.looseObject({ listing: ListingRowSchema });

export const ADMIN_API_RESOURCES = {
  "attendee-statuses": {
    createBodySchema: attendeeStatusApi.bodies.create,
    fields: STATUS_FIELDS,
    ...resourceTableRow("Status", "attendee-statuses", AttendeeStatusRowSchema),
    updateBodySchema: attendeeStatusApi.bodies.update,
  },
  attendees: {
    createBodySchema: CreateAttendeeBodySchema,
    idParam: "attendeeId",
    // The create and the update are the standard routes this surface serves.
    label: "Customer",
    path: "attendees",
    serves: { create: true, update: true },
    singleSchema: v.looseObject({ attendee: AttendeeRowSchema }),
    updateBodySchema: UpdateAttendeeBodySchema,
  },
  attributes: {
    children: {
      options: {
        createBodySchema: OptionBodySchema,
        idParam: "optionId",
        path: "options",
        responseSchema: attributeTableRow.singleSchema,
        updateBodySchema: OptionBodySchema,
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
        createBodySchema: CreateExternalLinkBodySchema,
        idParam: "linkId",
        path: "links",
        responseSchema: v.looseObject({
          link: ExternalSourceLinkRowSchema,
        }),
        updateBodySchema: UpdateExternalLinkBodySchema,
      },
    },
    custom: EXTERNAL_SOURCE_CUSTOM_ROUTES,
    feature: "externalSources",
    ...externalSourceApi,
    ...resourceTableRow("Source", "external-sources", ExternalSourceRowSchema),
  },
  groups: {
    ...groupApi,
    ...resourceTableRow("Group", "groups", GroupRowSchema),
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
    access: LISTING_WRITE_KEYS,
    createBodySchema: CreateListingBodySchema,
    /* jscpd:ignore-start -- declarative custom API subpath table */
    custom: {
      attendees: {
        method: "GET",
        responseSchema: v.object({ attendees: v.array(AttendeeRowSchema) }),
        subpath: ":listingId/attendees",
      },
      deactivate: {
        method: "POST",
        responseSchema: listingSingleResponse,
        subpath: ":listingId/deactivate",
      },
      reactivate: {
        method: "POST",
        responseSchema: listingSingleResponse,
        subpath: ":listingId/reactivate",
      },
    },
    /* jscpd:ignore-end */
    fields: LISTING_FIELDS,
    ...resourceTableRow("Listing", "listings", ListingRowSchema),
    /** Older sites omit some metadata. Keep extra keys for CLI output. */
    listSchema: v.looseObject({
      admin_level: v.optional(AdminLevelSchema),
      currency: v.optional(v.string()),
      features: v.optional(
        v.partial(
          v.looseObject(v.entriesFromList(FIELD_FEATURES, v.boolean())),
        ),
      ),
      listings: v.array(ListingRowSchema),
    }),
    updateBodySchema: UpdateListingBodySchema,
  },
  questions: {
    children: {
      answers: {
        createBodySchema: OptionBodySchema,
        idParam: "answerId",
        path: "answers",
        responseSchema: v.looseObject({ question: QuestionRowSchema }),
        updateBodySchema: OptionBodySchema,
      },
    },
    custom: QUESTION_CUSTOM_ROUTES,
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
    listSchema: ReviewListSchema,
    updateBodySchema: UpdateReviewBodySchema,
  },
  ...servicingApiResources,
  settings: settingsApiResource,
  "site-pages": sitePagesApiResource,
  ...stockApiResources,
} as const satisfies Record<string, AdminApiResource>;

export type AdminApiResourceName = keyof typeof ADMIN_API_RESOURCES;
