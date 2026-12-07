import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { TransactionValidationError } from "#db/transaction-error.ts";
import { transactionValidationMessageOrRethrow } from "#shared/rest/write-error.ts";

it("returns the message for transaction validation errors", () => {
  expect(
    transactionValidationMessageOrRethrow(
      new TransactionValidationError("Blocked"),
    ),
  ).toBe("Blocked");
});

it("rethrows ordinary errors", () => {
  expect(() =>
    transactionValidationMessageOrRethrow(new Error("Broken")),
  ).toThrow("Broken");
});
