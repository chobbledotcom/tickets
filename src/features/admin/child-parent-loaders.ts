import { primaryFieldsByIdOrNull } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";

/** Parent fields an attribute option add or refusal needs. */
export const loadAttributeOptionParent = primaryFieldsByIdOrNull(
  tables.attributes,
  "id",
  "name",
);

/** Parent fields an answer add or refusal needs. */
export const loadAnswerParent = primaryFieldsByIdOrNull(
  tables.questions,
  "id",
  "displayType",
);
