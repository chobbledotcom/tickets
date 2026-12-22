import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  type ExpectedRefusal,
  outcomeOf,
} from "#scripts/verify-models/subscriptions/environment.ts";

const refusals: readonly ExpectedRefusal<string>[] = [
  [(error) => error instanceof RangeError, "out of range"],
  [(error) => error instanceof TypeError, "wrong type"],
];

describe("the outcome of one production call", () => {
  it("gives the result of a call that returns", async () => {
    const outcome = await outcomeOf(
      () => Promise.resolve("returned"),
      refusals,
    );
    expect(outcome).toBe("returned");
  });

  it("gives the outcome of the refusal that accepts the error", async () => {
    const outcome = await outcomeOf(
      () => Promise.reject(new TypeError("a refusal the scenario expects")),
      refusals,
    );
    expect(outcome).toBe("wrong type");
  });

  it("requires an Error with the exact refusal message", async () => {
    const refuse = (fault: unknown) =>
      outcomeOf(() => Promise.reject(fault), [["payment refused", "retry"]]);
    expect(await refuse(new Error("payment refused"))).toBe("retry");
    for (const fault of [
      new Error("payment refused twice"),
      "payment refused",
    ]) {
      await expect(refuse(fault)).rejects.toBe(fault);
    }
  });

  it("lets an error escape when no expected refusal accepts it", async () => {
    const fault = new Error("an unexpected fault");
    await expect(outcomeOf(() => Promise.reject(fault), refusals)).rejects.toBe(
      fault,
    );
  });
});
