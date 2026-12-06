import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { tryStep } from "#shared/try-step.ts";

it("tryStep returns the step's own outcome when it does not throw", async () => {
  const result = await tryStep("Deploy", () =>
    Promise.resolve({ ok: true as const, value: 42 }),
  );
  expect(result).toEqual({ ok: true, value: 42 });
});

it("tryStep turns a thrown Error into a labelled failure", async () => {
  const result = await tryStep("Deploy", () => {
    throw new Error("network down");
  });
  expect(result).toEqual({ error: "Deploy: network down", ok: false });
});

it("tryStep stringifies a non-Error thrown value", async () => {
  const result = await tryStep("Deploy", () => {
    // A bare string throw (not an Error) must not read `.message` off it.
    throw "boom";
  });
  expect(result).toEqual({ error: "Deploy: boom", ok: false });
});
