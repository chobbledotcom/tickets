// effects: pure
/**
 * The write fields that field lists declare, by resource, where the resource
 * table does not carry the list itself. Each resource also names the body keys
 * outside its list: the linked id lists, the package members, and the slug an
 * update can change. Those keys are checked against the body type, so a new
 * body key without a row is a compile error.
 */

import type * as v from "valibot";
import type {
  stockItemApi,
  stockLocationApi,
} from "#shared/admin-api-stock.ts";
import type { SnakeWord } from "#shared/column-names.ts";
import type { UpdateCategoryBody } from "#shared/records/category-body.ts";
import { CATEGORY_FIELDS } from "#shared/records/category-fields.ts";
import type {
  PackageMemberBody,
  UpdateGroupBody,
} from "#shared/records/group-body.ts";
import {
  GROUP_FIELDS,
  GROUP_WRITE_KEYS,
} from "#shared/records/group-fields.ts";
import type { UpdateListingBody } from "#shared/records/listing-body.ts";
import {
  LISTING_FIELDS,
  LISTING_WRITE_KEYS,
} from "#shared/records/listing-fields.ts";
import { STATUS_FIELDS } from "#shared/records/status-fields.ts";
import type { FieldSpecs, KeyAccess } from "#shared/rest/field-specs.ts";
import { REVISION_FIELD } from "#shared/stock/revision.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import type { ExtraField, ExtraFieldMap, ValueForm } from "./field-docs.ts";
import { listOfObjects } from "./value-forms.ts";

/** The body keys a write takes beside its field list. */
type ExtraFields<Body, Fields extends FieldSpecs> = Record<
  Exclude<keyof Body, SnakeWord<Fields[number]["key"]>>,
  ExtraField
>;

/** A body key that links records by id. */
const ID_LIST: ExtraField = {
  value: { form: "list_of", of: { form: "whole_number", min: 1 } },
};

/** The slug an update can change. A create makes its own. */
const UPDATE_SLUG: ExtraField = {
  only: "update",
  value: { form: "text" },
};

/** The keys of one package member. A key that the body type gains must be
 *  named here. */
const PACKAGE_MEMBER_KEYS = {
  day_prices: true,
  listing_id: true,
  price: true,
  quantity: true,
} satisfies Record<keyof PackageMemberBody, true>;

const PACKAGE_MEMBERS: ValueForm = listOfObjects(
  Object.keys(PACKAGE_MEMBER_KEYS),
);

const CATEGORY_EXTRA_FIELDS = {
  group_ids: ID_LIST,
  listing_ids: ID_LIST,
  parent_category_id: {
    value: { form: "or_null", of: { form: "whole_number", min: 1 } },
  },
  slug: UPDATE_SLUG,
} satisfies ExtraFields<UpdateCategoryBody, typeof CATEGORY_FIELDS>;

const LISTING_EXTRA_FIELDS = {
  attribute_option_ids: ID_LIST,
  category_ids: ID_LIST,
  child_listing_ids: ID_LIST,
  group_ids: ID_LIST,
  slug: UPDATE_SLUG,
} satisfies ExtraFields<UpdateListingBody, typeof LISTING_FIELDS>;

const GROUP_EXTRA_FIELDS = {
  category_ids: ID_LIST,
  package_members: { value: PACKAGE_MEMBERS },
  slug: UPDATE_SLUG,
} satisfies ExtraFields<UpdateGroupBody, typeof GROUP_FIELDS>;

/** The write fields one resource declares: its field list, and the body keys
 *  outside the list. `access` holds the access rule of every key that has
 *  one. The server reads the same rules when it refuses a write. */
export type DeclaredFields = {
  access: readonly KeyAccess[];
  extras: ExtraFieldMap;
  fields: FieldSpecs;
};

/** A resource whose only write keys are its field list. */
const listOnly = (fields: FieldSpecs): DeclaredFields => ({
  access: fields,
  extras: {},
  fields,
});

const STOCK_EXTRA_FIELDS = {
  attribute_option_ids: ID_LIST,
  [REVISION_FIELD]: {
    only: "update",
    required: true,
    value: { form: "whole_number", min: 1 },
  },
} satisfies ExtraFields<
  v.InferInput<typeof stockLocationApi.updateBodySchema>,
  typeof STOCK_SYSTEM.fields.location
> &
  ExtraFields<
    Omit<v.InferInput<typeof stockItemApi.updateBodySchema>, "listing_id">,
    typeof STOCK_SYSTEM.fields.item
  >;

const revisionFields = (fields: FieldSpecs): DeclaredFields => ({
  access: [...fields, { feature: "attributes", key: "attributeOptionIds" }],
  extras: STOCK_EXTRA_FIELDS,
  fields,
});

/** The declared write fields of each resource that keeps them here, by
 *  resource path. A resource that is absent here carries its field list on its
 *  resource table entry. Otherwise it declares its fields in the body schemas
 *  of the resource table. */
export const DECLARED_FIELDS: Readonly<Record<string, DeclaredFields>> = {
  "attendee-statuses": listOnly(STATUS_FIELDS),
  categories: {
    access: CATEGORY_FIELDS,
    extras: CATEGORY_EXTRA_FIELDS,
    fields: CATEGORY_FIELDS,
  },
  groups: {
    access: GROUP_WRITE_KEYS,
    extras: GROUP_EXTRA_FIELDS,
    fields: GROUP_FIELDS,
  },
  listings: {
    access: LISTING_WRITE_KEYS,
    extras: LISTING_EXTRA_FIELDS,
    fields: LISTING_FIELDS,
  },
  "stock-items": revisionFields(STOCK_SYSTEM.fields.item),
  "stock-locations": revisionFields(STOCK_SYSTEM.fields.location),
};
