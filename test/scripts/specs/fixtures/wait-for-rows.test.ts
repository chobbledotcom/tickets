import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { waitForRows } from "#test/scripts/specs/fixtures/concurrent.steps.ts";

describe("waitForRows", () => {
  it("returns at once when every row has already written", async () => {
    const path = await Deno.makeTempFile();
    await Deno.writeTextFile(path, "one\ntwo\n");
    expect(await waitForRows(path)).toBe(undefined);
  });

  it("polls until the missing row's line appears", async () => {
    const path = await Deno.makeTempFile();
    await Deno.writeTextFile(path, "one\n");
    // The second row's line arrives after the first poll. Await the append so
    // the write settles before the test returns.
    const append = (async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await Deno.writeTextFile(path, "two\n", { append: true });
    })();
    try {
      await waitForRows(path, { pollMs: 1 });
      expect(
        (await Deno.readTextFile(path)).split("\n").filter(Boolean),
      ).toEqual(["one", "two"]);
    } finally {
      await append;
    }
  });
});
