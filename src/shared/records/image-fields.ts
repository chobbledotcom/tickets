// effects: pure
/** The image metadata fields: write cap checks, API body views, and the
 *  upload and edit forms all derive from this one list. */

import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import type { FormField } from "#shared/rest/field-specs.ts";

export const IMAGE_FIELDS = [
  {
    key: "name",
    kind: "name",
    label: "images.field.name",
    required: true,
  },
  {
    key: "altText",
    kind: "text",
    label: "images.field.alt_text",
    maxLength: MAX_INPUT_LENGTH,
    required: false,
  },
] as const satisfies readonly FormField[];
