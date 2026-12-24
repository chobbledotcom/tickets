import * as v from "valibot";

/** Emitted facts and trace witnesses use the same scalar values. */
export const scalars = {
  Bool: v.boolean(),
  Int: v.pipe(v.number(), v.safeInteger("Expected a safe integer.")),
  // JSON also emits backspace and Unicode escapes. TLA does not read them.
  Str: v.pipe(
    v.string(),
    v.check((s) => !/(?![\t\n\f\r])[\p{Cc}\p{Cs}]/u.test(s)),
  ),
};
export const tlaScalar = v.union([scalars.Bool, scalars.Int, scalars.Str]);
