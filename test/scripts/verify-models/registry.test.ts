import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { checkVerification } from "#scripts/check-tla/run.ts";
import { registeredModel } from "./support/registered-model.ts";

it("every maintained model and helper meets the source policy", async () => {
  const errors: string[] = [];
  const result = await checkVerification({
    log: () => {},
    logError: (line) => errors.push(line),
  });
  expect({ errors, result }).toEqual({ errors: [], result: 0 });
});

it("data consumers refuse an undeclared model instead of producing unrelated facts", () => {
  expect(() => registeredModel("UnregisteredCheckout").data()).toThrow(
    /no declaration.*UnregisteredCheckout/,
  );
});

it("a helper cannot be consumed as a model fact source", () => {
  expect(() => registeredModel("ModelRules").data()).toThrow(
    /declares no model facts/,
  );
});
