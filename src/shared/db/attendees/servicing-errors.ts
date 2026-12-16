// effects: pure
import { namedError } from "#shared/named-error.ts";

/** An operator can correct the request and submit it again. */
export class ServicingInputError extends namedError("ServicingInputError") {}

/** A service event can disappear between the form read and the save. */
export class ServicingNotFoundError extends namedError(
  "ServicingNotFoundError",
) {}
