import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { MASK_SENTINEL } from "#db/settings/mask.ts";
import { FormParams } from "#shared/form-data.ts";
import {
  classifySecretValue,
  processSecretField,
} from "#shared/forms/secret.ts";

describe("classifySecretValue", () => {
  it("returns unchanged for the mask sentinel", () => {
    expect(classifySecretValue(MASK_SENTINEL)).toEqual({ action: "unchanged" });
  });

  it("returns cleared for an empty string", () => {
    expect(classifySecretValue("")).toEqual({ action: "cleared" });
  });

  it("returns provided for a non-empty non-sentinel string", () => {
    expect(classifySecretValue("sk_test_123")).toEqual({
      action: "provided",
      value: "sk_test_123",
    });
  });
});

describe("processSecretField", () => {
  it("returns unchanged for the mask sentinel", () => {
    expect(
      processSecretField(new FormParams({ key: MASK_SENTINEL }), "key"),
    ).toEqual({ action: "unchanged" });
  });

  it("returns cleared for empty, whitespace-only, or absent fields", () => {
    expect(processSecretField(new FormParams({ key: "" }), "key")).toEqual({
      action: "cleared",
    });
    expect(processSecretField(new FormParams({ key: "   " }), "key")).toEqual({
      action: "cleared",
    });
    expect(processSecretField(new FormParams({}), "key")).toEqual({
      action: "cleared",
    });
  });

  it("trims and returns provided for a non-empty non-sentinel value", () => {
    expect(
      processSecretField(new FormParams({ key: "  sk_test_123  " }), "key"),
    ).toEqual({ action: "provided", value: "sk_test_123" });
  });
});
