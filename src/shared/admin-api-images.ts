// effects: pure
/**
 * The image library's wire shapes: one image row, the records that show it,
 * and the two write bodies. The resource table and every route read them from
 * here. A field the server answers and a field a caller sends then have the
 * same spelling.
 */

import * as v from "valibot";
import { ItemRefSchema, ItemRefsRow } from "#shared/admin-api-item-links.ts";
import { IMAGE_FIELDS } from "#shared/records/image-fields.ts";
import {
  apiBodyPair,
  nonEmptyTextField,
  textField,
} from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import { stringFields } from "#shared/validation/string.ts";

/** One image as the admin API answers with it: the stored name and alt text,
 *  and the two URLs of its stored files. It also carries the records that
 *  show it. */
export const ImageRowSchema = v.looseObject({
  ...stringFields("alt_text", "name", "thumb_url", "url"),
  ...ItemRefsRow,
  delete_pending: v.boolean(),
});

/** The body an image create carries. It holds the file bytes as base64 text,
 *  the type the caller declares, and the metadata the library shows. The
 *  messages are the wire answers, so the route and the schema cannot drift. */
const imageBodies = apiBodyPair(
  {
    ...apiFieldsOf(IMAGE_FIELDS),
    name: textField("name", "Image name is required"),
  },
  {
    createOnly: {
      content_type: nonEmptyTextField(
        "content_type",
        "content_type is required",
      ),
      file: nonEmptyTextField("file", "file is required"),
    },
    updateOnly: {
      items: v.array(ItemRefSchema, "items must be an array"),
    },
  },
);

export const CreateImageBodySchema = imageBodies.create;

/** The body an image update carries: every writable field optional. `items`
 *  replaces the records that show the image. An absent key leaves the stored
 *  links alone. The create-only file fields do not belong to an update. */
export const UpdateImageBodySchema = imageBodies.update;
