import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { TransactionValidationError } from "#db/transaction-error.ts";
import {
  createResultOf,
  transactionValidationMessageOrRethrow,
} from "#shared/rest/write-error.ts";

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

it("turns a create verdict into the row or the text that refused it", () => {
  expect(
    createResultOf({ kind: "written", row: { id: 7 } }, "Row not found"),
  ).toEqual({ ok: true, row: { id: 7 } });
  expect(
    createResultOf({ kind: "refused", message: "Name taken" }, "Row not found"),
  ).toEqual({ error: "Name taken", ok: false });
  expect(createResultOf({ kind: "not-found" }, "Row not found")).toEqual({
    error: "Row not found",
    ok: false,
  });
});
