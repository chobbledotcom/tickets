import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  isSet,
  parsed,
  snapGetters,
  withProperties,
} from "#db/settings/namespace.ts";
import { settings } from "#db/settings.ts";
import { stateCell } from "#shared/fp-cells.ts";

describe("db > settings namespace", () => {
  it("adds every property of the part to the target", () => {
    const target = { alreadyHere: "kept" };

    const merged = withProperties(target, { added: "new" });

    // The settings namespace merges its parts one after another, each onto the
    // object the last one returned.
    expect(merged).toBe(target);
    expect({ added: merged.added, alreadyHere: merged.alreadyHere }).toEqual({
      added: "new",
      alreadyHere: "kept",
    });
  });

  it("keeps a getter a getter, so it reads the value at read time", () => {
    let stored = "first";
    const part = {
      get live(): string {
        return stored;
      },
    };

    const merged = withProperties({}, part);
    stored = "second";

    // A spread would call the getter once, at assembly time, and freeze
    // "first" here.
    expect(merged.live).toBe("second");
  });

  it("keeps the generated getters enumerable", () => {
    const getters = snapGetters({ theme: "theme" });

    expect(Object.keys(getters)).toEqual(["theme"]);
  });

  it("reads an is-set getter from the snapshot", () => {
    const getters = snapGetters({ hasKey: isSet("email_api_key") });

    settings.setForTest({ email_api_key: "secret" });
    try {
      expect(getters.hasKey).toBe(true);
      settings.setForTest({ email_api_key: "" });
      expect(getters.hasKey).toBe(false);
    } finally {
      settings.clearTestOverrides();
    }
  });

  it("memoizes a parsed getter by stored string value", () => {
    const calls = stateCell(0);
    const getters = snapGetters({
      parsed: parsed("country", (stored) => {
        calls.write(calls.get() + 1);
        return { code: stored };
      }),
    });

    settings.setForTest({ country: "GB" });
    try {
      const first = getters.parsed;
      const second = getters.parsed;
      expect(first).toEqual({ code: "GB" });
      expect(second).toBe(first);
      expect(calls.get()).toBe(1);
      settings.setForTest({ country: "US" });
      expect(getters.parsed).toEqual({ code: "US" });
      expect(calls.get()).toBe(2);
    } finally {
      settings.clearTestOverrides();
    }
  });
});
