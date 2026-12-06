import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { aliasPaths } from "#scripts/unread-fields/aliases.ts";

describe("aliasPaths", () => {
  it("gives a folder alias a wildcard on both sides", () => {
    expect(aliasPaths({ "#db/": "./src/shared/db/" })).toEqual({
      "#db/*": ["./src/shared/db/*"],
    });
  });

  it("leaves an alias for one file exact", () => {
    expect(aliasPaths({ "#fp": "./src/fp.ts" })).toEqual({
      "#fp": ["./src/fp.ts"],
    });
  });

  it("ignores the npm and jsr entries beside them", () => {
    expect(
      aliasPaths({ "#fp": "./src/fp.ts", valibot: "npm:valibot@^1.4.1" }),
    ).toEqual({ "#fp": ["./src/fp.ts"] });
  });

  it("maps an empty import table to no paths", () => {
    expect(aliasPaths({})).toEqual({});
  });

  it("maps an absent import table to no paths", () => {
    // A repository can leave `imports` out of deno.json altogether. That is
    // a repository with no aliases, not a repository the scan cannot read.
    expect(aliasPaths(undefined)).toEqual({});
  });
});
