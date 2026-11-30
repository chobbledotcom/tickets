// effects: pure
/** The external source fields: the API bodies and the JSON body read derive
 *  from this one list. */

import type { FieldSpecs } from "#shared/rest/field-specs.ts";

/* jscpd:ignore-start -- a list of strings, not code */
export const EXTERNAL_SOURCE_FIELDS = [
  { key: "name", kind: "name", required: true },
  { key: "urlPattern", kind: "sealedText", required: true },
] as const satisfies FieldSpecs;
/* jscpd:ignore-end */
