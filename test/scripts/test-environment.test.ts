import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { applyDenoEnv, setDenoEnv } from "#scripts/environment-values.ts";
import { withEnvironment } from "#scripts/test-environment.ts";

/** Names nothing else in the suite reads or writes. `Deno.env` belongs to the
 * whole process, and test files run side by side in it, so borrowing a real
 * setting's name here would let this test and a neighbour clobber each other. */
const EMPTY = "TICKETS_TEST_ENVIRONMENT_EMPTY";
const MISSING = "TICKETS_TEST_ENVIRONMENT_MISSING";

describe("temporary environment", () => {
  it("restores empty and missing values exactly", async () => {
    Deno.env.set(EMPTY, "");
    Deno.env.delete(MISSING);
    try {
      await expect(
        withEnvironment({ [EMPTY]: "localhost", [MISSING]: "43210" }, () => {
          expect(Deno.env.get(EMPTY)).toBe("localhost");
          expect(Deno.env.get(MISSING)).toBe("43210");
          throw new Error("Task failed");
        }),
      ).rejects.toThrow("Task failed");

      expect(Deno.env.get(EMPTY)).toBe("");
      expect(Deno.env.get(MISSING)).toBe(undefined);
    } finally {
      Deno.env.delete(EMPTY);
      Deno.env.delete(MISSING);
    }
  });

  it("returns the task result before restoring existing values", async () => {
    Deno.env.set(EMPTY, "before");
    try {
      const result = await withEnvironment({ [EMPTY]: "during" }, () =>
        Promise.resolve(Deno.env.get(EMPTY)),
      );
      expect(result).toBe("during");
      expect(Deno.env.get(EMPTY)).toBe("before");
    } finally {
      Deno.env.delete(EMPTY);
    }
  });

  it("sets and deletes values with setDenoEnv and applyDenoEnv", () => {
    try {
      setDenoEnv(EMPTY, "one");
      expect(Deno.env.get(EMPTY)).toBe("one");
      setDenoEnv(EMPTY, undefined);
      expect(Deno.env.get(EMPTY)).toBe(undefined);

      applyDenoEnv({ [EMPTY]: "alpha", [MISSING]: "beta" });
      expect(Deno.env.get(EMPTY)).toBe("alpha");
      expect(Deno.env.get(MISSING)).toBe("beta");

      applyDenoEnv({ [EMPTY]: undefined, [MISSING]: "gamma" });
      expect(Deno.env.get(EMPTY)).toBe(undefined);
      expect(Deno.env.get(MISSING)).toBe("gamma");
    } finally {
      applyDenoEnv({ [EMPTY]: undefined, [MISSING]: undefined });
    }
  });
});
