// effects: pure
/** The listing admin API write bodies. They sit beside the listing fields, so
 *  the server's field read and the CLI's body check read one shape. The field
 *  views come from {@link LISTING_FIELDS}. The id lists and the update slug
 *  are the keys outside that list. */

import * as v from "valibot";
import { LISTING_FIELDS } from "#shared/records/listing-fields.ts";
import {
  type ApiBody,
  apiBodyPair,
  idListField,
  sameViews,
  textField,
  UPDATE_SLUG_FIELD,
} from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";

/** A listing date: a UTC instant text, or null to clear it. The field read
 *  checks the instant itself, so both surfaces keep one date rule. */
const listingDateViews = sameViews(
  v.optional(
    v.nullable(v.string("date must be a UTC instant of a real calendar day")),
  ),
);

/** The listing name: a create answers the catalog mapper's empty-name
 *  message, which differs from the field's required message. */
const listingNameViews = textField(
  "name",
  "name is required",
  (text) => text.trim(),
  "name cannot be empty",
);

const joinIdFields = {
  attribute_option_ids: idListField("attribute_option_ids"),
  category_ids: idListField("category_ids"),
  group_ids: idListField("group_ids"),
};

/** The listing join-id arrays checked on both create and update. */
export const ListingJoinIdsSchema = apiBodyPair(joinIdFields).create;

const listingBodies = apiBodyPair(
  {
    ...apiFieldsOf(LISTING_FIELDS),
    attribute_option_ids: joinIdFields.attribute_option_ids,
    category_ids: joinIdFields.category_ids,
    child_listing_ids: idListField(
      "child_listing_ids",
      "child_listing_ids must be an array of listing ids",
      "child_listing_ids must contain only positive integer listing ids",
    ),
    date: listingDateViews,
    group_ids: joinIdFields.group_ids,
    name: listingNameViews,
  },
  { updateOnly: UPDATE_SLUG_FIELD },
);

/** The body a listing create accepts. */
export const CreateListingBodySchema = listingBodies.create;

/** The body a listing update accepts. */
export const UpdateListingBodySchema = listingBodies.update;

/**
 * @unread-fields dynamic-read: withParsedJoinIds, readChildListingIds, and readBody read each
 * field by key off the raw JSON body record.
 */
export type CreateListingBody = ApiBody<typeof CreateListingBodySchema>;
/**
 * @unread-fields dynamic-read: withParsedJoinIds, readChildListingIds, readBody, and
 * parseUpdatedListingSlug read each field by key off the raw JSON body.
 */
export type UpdateListingBody = ApiBody<typeof UpdateListingBodySchema>;
