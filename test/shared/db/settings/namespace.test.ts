import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { isSet, snapGetters, withProperties } from "#db/settings/namespace.ts";
import { settings } from "#db/settings.ts";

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
});
