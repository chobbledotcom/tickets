import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { FormParams } from "#shared/forms/data.ts";
import { processSecretField } from "#shared/forms/secret.ts";

describe("processSecretField", () => {
  it("classifies sentinel, blank, and trimmed secret submissions", () => {
    expect(
      processSecretField(new FormParams({ key: MASK_SENTINEL }), "key"),
    ).toEqual({ action: "unchanged" });
    for (const form of [{ key: "" }, { key: "   " }, {}]) {
      expect(processSecretField(new FormParams(form), "key")).toEqual({
        action: "cleared",
      });
    }
    expect(
      processSecretField(new FormParams({ key: "  sk_test_123  " }), "key"),
    ).toEqual({ action: "provided", value: "sk_test_123" });
  });
});
