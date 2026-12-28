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
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import {
  oneOfRule,
  type ParamFault,
  paramFault,
} from "#shared/param-faults.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { positiveIntegerSchema } from "#shared/validation/number.ts";
import {
  EXTERNAL_LINK_KINDS,
  ExternalLinkKindSchema,
  ExternalUrlPatternSchema,
} from "./types.ts";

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

/** One link returned by a cross-source search, with the source that holds it. */
const CrossSourceLinkRowSchema = v.looseObject({
  ...ExternalSourceLinkRowSchema.entries,
  source_name: v.string(),
});

const CrossSourceLinksResponseSchema = v.object({
  links: v.array(CrossSourceLinkRowSchema),
});

/** Custom read routes for external source links. Literal paths win over `:sourceId`. */
export const EXTERNAL_SOURCE_CUSTOM_ROUTES = {
  linkLookup: {
    method: "GET" as const,
    responseSchema: CrossSourceLinksResponseSchema,
    subpath: "lookup",
  },
  linkSearch: {
    method: "GET" as const,
    responseSchema: CrossSourceLinksResponseSchema,
    subpath: "links",
  },
  links: {
    method: "GET" as const,
    responseSchema: v.object({
      links: v.array(ExternalSourceLinkRowSchema),
    }),
    subpath: ":sourceId/links",
  },
} as const;

/** @unread-fields external-output: jsonResponse serialises the full source link row. */
export type AdminApiExternalSourceLink = v.InferOutput<
  typeof ExternalSourceLinkRowSchema
>;

/** One external id: trimmed non-empty text within the short-input cap. */
export const RequiredExternalIdSchema: v.GenericSchema<string> = v.pipe(
  v.string("external_id must be a string"),
  v.trim(),
  v.nonEmpty("external_id is required"),
  v.maxLength(
    MAX_INPUT_LENGTH,
    `external_id must be ${MAX_INPUT_LENGTH} characters or fewer`,
  ),
);

/** One external source id as a body carries it. */
export const ExternalSourceIdSchema: v.GenericSchema<number> =
  positiveIntegerSchema(
    "external_source_id must be a whole number of 1 or more",
  );

/** The source id and external id pair another resource's create body carries. */
const ExternalLinkReferenceSchema = v.object({
  external_id: RequiredExternalIdSchema,
  external_source_id: ExternalSourceIdSchema,
});

/** The external id and source id that one body names, or none. */
export const externalLinkReference = (body: {
  readonly external_id?: unknown;
  readonly external_source_id?: unknown;
}): Result<
  { externalId: string; sourceId: number } | undefined,
  ParamFault<"link">
> => {
  const { external_id: externalId, external_source_id: sourceId } = body;
  if (externalId === undefined && sourceId === undefined) {
    return okResult(undefined);
  }
  if (externalId === undefined || sourceId === undefined) {
    return errorResult(
      paramFault("link", "", "external_source_id and external_id go together"),
    );
  }
  const parsed = v.safeParse(ExternalLinkReferenceSchema, {
    external_id: externalId,
    external_source_id: sourceId,
  });
  return parsed.success
    ? okResult({
        externalId: parsed.output.external_id,
        sourceId: parsed.output.external_source_id,
      })
    : errorResult(paramFault("link", "", parsed.issues[0].message));
};

const ExclusiveExternalTargetSchema = v.optional(
  v.boolean("exclusive_target must be true or false"),
);

/** The record and optional external id every link write carries. */
const ExternalLinkWriteFields = {
  external_id: v.optional(v.nullable(RequiredExternalIdSchema)),
  link_id: positiveIntegerSchema("link_id must be a whole number of 1 or more"),
  link_type: v.picklist(
    EXTERNAL_LINK_KINDS,
    `link_type ${oneOfRule(ExternalLinkKindSchema)}`,
  ),
};

/** The body a link update carries: the kind of record, which one, and its id
 *  at the source. Leave external_id out or null when the other system has not
 *  named the record yet. */
export const UpdateExternalLinkBodySchema = v.strictObject(
  ExternalLinkWriteFields,
);

/** The body a link create carries: the record, an optional external id, and
 *  the optional exclusive-target switch. */
export const CreateExternalLinkBodySchema = v.strictObject({
  exclusive_target: ExclusiveExternalTargetSchema,
  ...ExternalLinkWriteFields,
});
/** @unread-fields schema-driven: parsed by recordChild. */
export type AdminApiCreateExternalLinkBody = v.InferOutput<
  typeof CreateExternalLinkBodySchema
>;
