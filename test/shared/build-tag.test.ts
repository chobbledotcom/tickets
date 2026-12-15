import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { isoToTag } from "#shared/build-tag.ts";

describe("isoToTag", () => {
  it("produces the vYYYY-MM-DD-HHMMSS format the release workflow expects", () => {
    expect(isoToTag("2026-03-28T14:30:22.000Z")).toBe("v2026-03-28-143022");
  });

  it("uses UTC so local timezone does not shift the tag", () => {
    const iso = "2026-06-15T23:59:59.000Z";
    const tag = isoToTag(iso);
    expect(tag).toBe("v2026-06-15-235959");
    expect(tag).toBe(isoToTag(new Date(iso).toISOString()));
  });

  it("zero-pads single-digit month/day/hour/minute/second", () => {
    expect(isoToTag("2026-01-02T03:04:05.000Z")).toBe("v2026-01-02-030405");
  });

  it("rounds down sub-second precision (releases are second-resolution)", () => {
    expect(isoToTag("2026-03-28T14:30:22.999Z")).toBe("v2026-03-28-143022");
  });
});
