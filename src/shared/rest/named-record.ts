/**
 * The common declaration of a record whose row and input both carry a `name`.
 * The display name, the log name, and the confirmation column are the same
 * fact on every such record. They are filled here. A record with no field
 * list of its own or of its API entry gets the name field. So no named
 * record can omit the name cap.
 */

import { NAME_FIELD } from "#shared/rest/field-caps.ts";
import {
  defineRecord,
  type RecordDefiner,
  type RecordShape,
  recordFieldsOrNull,
} from "#shared/rest/record.ts";

/** A record whose row and input both carry its display name. */
type NamedShape = RecordShape & {
  row: { id: number; name: string };
  input: { name: string };
};

export const defineNamedRowRecord = <Shape extends NamedShape>(): RecordDefiner<
  Shape,
  "logName" | "nameField" | "nameOf"
> =>
  ((
    spec: Parameters<
      RecordDefiner<Shape, "logName" | "nameField" | "nameOf">
    >[0],
  ) =>
    defineRecord<Shape>()({
      ...spec,
      // A name past the limit of a text box gets the length refusal, so the
      // form can save the record again.
      fields: recordFieldsOrNull(spec) ?? [NAME_FIELD],
      logName: (input) => input.name,
      nameField: "name",
      nameOf: (row) => row.name,
    })) as RecordDefiner<Shape, "logName" | "nameField" | "nameOf">;
