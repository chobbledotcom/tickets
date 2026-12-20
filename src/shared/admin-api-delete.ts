// effects: pure
import * as v from "valibot";

/** Every confirmed delete needs the current name of the record. */
export const DeleteBodySchema = v.object({
  confirm_identifier: v.string(),
});
