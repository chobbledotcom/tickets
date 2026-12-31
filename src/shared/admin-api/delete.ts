// effects: pure
import * as v from "valibot";

/** Every confirmed delete needs the current name of the record. */
export const DeleteBodySchema = v.strictObject({
  confirm_identifier: v.string(),
});
