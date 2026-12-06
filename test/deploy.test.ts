import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { denoServeHandler } from "#src/serve-app.ts";
import { importEntry } from "#test-utils/entry.ts";

it("the Deno Deploy entry serves through the Deno adapter", async () => {
  expect(await importEntry("#src/deploy.ts", "deploy")).toEqual([
    [denoServeHandler],
  ]);
});
