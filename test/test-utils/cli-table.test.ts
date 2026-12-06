import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { parseOrUsage } from "#test-utils/cli-table.ts";

describe("parseOrUsage", () => {
  it("answers a usage error's exit code and message", () => {
    expect(parseOrUsage(["get", "gadgets"])).toEqual({
      code: 2,
      message: "The 'get' command needs the gadget id.",
    });
  });

  it("throws when the command parses, so a test cannot pass by accident", () => {
    expect(() => parseOrUsage(["list", "gadgets"])).toThrow(
      "expected a usage error for list gadgets",
    );
  });
});
