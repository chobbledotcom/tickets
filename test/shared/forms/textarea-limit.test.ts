import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { maxTextareaValidator } from "#shared/forms/textarea-limit.ts";

describe("maxTextareaValidator", () => {
  const maximum = 3;
  const validate = maxTextareaValidator(maximum, "Reviews file");

  it("accepts the limit and names the field and both lengths", () => {
    expect(validate("abc")).toBeNull();
    expect(validate("abcd")).toBe(
      "Reviews file must be 3 characters or fewer (currently 4)",
    );
  });
});
