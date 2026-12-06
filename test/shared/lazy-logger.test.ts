import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { withLazyLogger } from "#shared/lazy-logger.ts";

describe("withLazyLogger", () => {
  it("runs the callback with the loaded logger", async () => {
    let seen: unknown;
    await withLazyLogger((logger) => {
      seen = logger.logError;
    });
    expect(typeof seen).toBe("function");
  });

  it("swallows a throwing callback so a fire-and-forget caller never rejects", async () => {
    // The caller does `void withLazyLogger(...)`; if this rejected it would be
    // an unhandled rejection. It must resolve instead.
    expect(
      await withLazyLogger(() => {
        throw new Error("logging blew up");
      }),
    ).toBe(undefined);
  });

  it("swallows a rejecting async callback too", async () => {
    // An async callback is assignable to the param; its rejection must be
    // awaited and caught, not leaked as an unhandled rejection.
    expect(
      await withLazyLogger(() =>
        Promise.reject(new Error("async logging blew up")),
      ),
    ).toBe(undefined);
  });
});
