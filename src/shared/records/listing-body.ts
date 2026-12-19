// effects: pure
/** The listing admin API write bodies. They sit beside the listing fields, so
 *  the server's field read and the CLI's body check read one shape. The field
 *  views come from {@link LISTING_FIELDS}. The id lists and the update slug
 *  are the keys outside that list. */

import { LISTING_FIELDS } from "#shared/records/listing-fields.ts";
import {
  type ApiBody,
  apiBodyPair,
  idListField,
  textField,
  UPDATE_SLUG_FIELD,
} from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";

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
    group_ids: joinIdFields.group_ids,
    name: listingNameViews,
  },
  { updateOnly: UPDATE_SLUG_FIELD },
);

/** The body a listing create accepts. */
export const CreateListingBodySchema = listingBodies.create;

/** The body a listing update accepts. */
export const UpdateListingBodySchema = listingBodies.update;

export type CreateListingBody = ApiBody<typeof CreateListingBodySchema>;
/**
 * @unread-fields dynamic-read: projectBodyFields reads each listing field by
 * snake_case key off the validated JSON body.
 */
export type UpdateListingBody = ApiBody<typeof UpdateListingBodySchema>;
