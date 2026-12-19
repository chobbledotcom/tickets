/** Shared parse-and-project test helper for `field-reads` tests. */

import { apiBodyPair, parseApiBody } from "#shared/rest/api-body-fields.ts";
import { projectBodyFields } from "#shared/rest/field-reads.ts";
import type { FieldSpecs } from "#shared/rest/field-specs.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import { okResult } from "#shared/result.ts";

/** Run the single-pass Valibot parse + projection pipeline over a field list. */
export const parseBody = <const Fields extends FieldSpecs>(
  fields: Fields,
  body: Record<string, unknown>,
  stored: object | null,
) => {
  const bodies = apiBodyPair(apiFieldsOf(fields));
  const parsed = parseApiBody(
    stored === null ? bodies.create : bodies.update,
    body,
  );
  return parsed.ok
    ? okResult(projectBodyFields(fields, parsed.value, stored))
    : parsed;
};
