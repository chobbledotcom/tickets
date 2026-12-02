/**
 * The external source record: its table, its one write rule, and its admin
 * surface. The owner's page only reads the directory. The JSON API writes it.
 */

import {
  deleteExternalSource,
  getAllExternalSources,
} from "#db/external-sources/queries.ts";
import {
  type ExternalSource,
  type ExternalSourceInput,
  ExternalUrlPatternSchema,
} from "#db/external-sources/types.ts";
import { records } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { withinCaps } from "#shared/forms/text-cap.ts";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { defineNamedRowRecord } from "#shared/rest/named-record.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { validatorFor } from "#shared/validation/parse.ts";

/** The one source rule: the URL pattern fits its box and holds only the
 *  placeholders the source fills. The field table declares the same cap. The
 *  record does not use that list for its caps, so this rule enforces it here.
 *  The body read already trimmed both texts and refused an empty one. */
const sourceRule = (
  input: ExternalSourceInput,
): Result<ExternalSourceInput> => {
  const capped = withinCaps(
    [{ label: "url_pattern", max: MAX_INPUT_LENGTH, text: input.urlPattern }],
    input,
  );
  if (!capped.ok) return capped;
  const invalidPattern = validatorFor(ExternalUrlPatternSchema)(
    input.urlPattern,
  );
  return invalidPattern === null
    ? okResult(input)
    : errorResult(invalidPattern);
};

export const externalSourceRecord = defineNamedRowRecord<
  RecordShapeOf<ExternalSource, ExternalSourceInput>
>()({
  activityName: "Source",
  api: ADMIN_API_RESOURCES["external-sources"],
  // The owner's page is the one route this record declares. Its audience is
  // the directory's audience at both doors. The page is read-only and declares
  // no delete route. The JSON delete therefore answers the page's audience too
  // rather than inventing a page the surface does not have.
  getAll: getAllExternalSources,
  load: records.external_sources.find,
  // Read-your-writes: the create and update answers re-read the row from the
  // primary, so a lagging replica cannot miss the row the write just made.
  loadAfterWrite: records.external_sources.findPrimary,
  onDelete: (id) => deleteExternalSource(id),
  rule: sourceRule,
  surface: { deleteDestination: "externalSources", list: "externalSources" },
  table: tables.external_sources,
});
