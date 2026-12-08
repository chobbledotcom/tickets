// effects: pure
/**
 * The wire shapes of the external sources admin API: the rows every answer
 * carries and the body a link write accepts. The source write bodies derive
 * from the source field list in the resource table.
 *
 * They sit beside the shared admin API resource table rather than inside it.
 * Two tables and their links need more shapes than one file can hold. The
 * resource entry itself stays in `admin-api-resources.ts`, so the paths and
 * the envelopes still come from one table.
 */

import * as v from "valibot";
import {
  ExternalLinkKindSchema,
  ExternalUrlPatternSchema,
} from "#db/external-sources/types.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

/** The writable fields of one source as an answer carries them. They are the
 *  name an admin reads and the URL pattern the source uses for one external
 *  id. */
const ExternalSourceRowFields = {
  name: v.string(),
  url_pattern: ExternalUrlPatternSchema,
};

/** One source as the admin API answers with it. The row schema stays open —
 *  the server owns the rest of the stored row (its created stamp). */
export const ExternalSourceRowSchema = v.looseObject({
  ...ExternalSourceRowFields,
  created: v.string(),
  id: v.number(),
});

/** @unread-fields external-output: jsonResponse serialises the complete source row. */
export type AdminApiExternalSource = v.InferOutput<
  typeof ExternalSourceRowSchema
>;

/** One record's external id at one source. The blind index stays in the
 *  database, so no row carries it. A link made before the other system named
 *  the record has no external id, and so no address. */
export const ExternalSourceLinkRowSchema = v.looseObject({
  created: v.string(),
  external_id: v.nullable(v.string()),
  id: v.number(),
  link_id: v.number(),
  link_type: ExternalLinkKindSchema,
  source_id: v.number(),
  url: v.nullable(v.string()),
});

/** @unread-fields external-output: jsonResponse serialises the complete source link row. */
export type AdminApiExternalSourceLink = v.InferOutput<
  typeof ExternalSourceLinkRowSchema
>;

export const ExclusiveExternalTargetSchema = v.optional(
  v.boolean("exclusive_target must be true or false"),
);

/** The body a link write carries: the kind of record, which one, and its id at
 *  the source. The same shape serves the link's create and its update. Leave
 *  external_id out when the other system has not named the record yet. */
export const CreateExternalLinkBodySchema = v.object({
  exclusive_target: ExclusiveExternalTargetSchema,
  external_id: v.optional(v.string()),
  link_id: integerAtLeast(1),
  link_type: ExternalLinkKindSchema,
});
/** @unread-fields dynamic-read: Route reads each field by key off the raw JSON body record. */
export type AdminApiCreateExternalLinkBody = v.InferOutput<
  typeof CreateExternalLinkBodySchema
>;
