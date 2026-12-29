import process from "node:process";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { envFlag, getEnv, requireEnv } from "#shared/env.ts";
import {
  getReadOnlyCutoffIso,
  getRenewalUrl,
  invalidReadOnlyCutoffOrNull,
  isInWarningWindow,
  isReadOnly,
  isReadOnlyFromCutoff,
  isReadOnlyWarning,
  isUpdateInProgress,
  parseWarnDays,
  siteMode,
} from "#shared/read-only-mode.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const KEY = "TEST_ENV_VAR_FOR_ENV_SPEC";

const DAY_MS = 86_400_000;

const isoFromNow = (offsetMs: number): string =>
  new Date(Date.now() + offsetMs).toISOString();

describeWithEnv(
  "env",
  {
    env: {
      [KEY]: undefined,
      READ_ONLY_FROM: undefined,
      READ_ONLY_WARN_DAYS: undefined,
      RENEWAL_URL: undefined,
      UPDATE_IN_PROGRESS: undefined,
    },
  },
  () => {
    describe("getEnv", () => {
      it("returns the value set in the environment", () => {
        process.env[KEY] = "hello";
        expect(getEnv(KEY)).toBe("hello");
      });

      it("returns undefined when the variable is not set", () => {
        expect(getEnv(KEY)).toBe(undefined);
      });

      it("returns an empty string when the variable is set to empty", () => {
        process.env[KEY] = "";
        expect(getEnv(KEY)).toBe("");
      });
    });

    describe("requireEnv", () => {
      it("returns the value when the variable is set", () => {
        process.env[KEY] = "required_value";
        expect(requireEnv(KEY)).toBe("required_value");
      });

      it("throws an error that names the missing key", () => {
        expect(() => requireEnv(KEY)).toThrow(KEY);
      });
    });

    describe("envFlag", () => {
      it("is true only when the variable equals 'true'", () => {
        const flag = envFlag(KEY);
        expect(flag()).toBe(false);
        for (const value of ["", "false", "1", "TRUE"]) {
          using _other = withEnv({ [KEY]: value });
          expect(flag()).toBe(false);
        }
        {
          using _enabled = withEnv({ [KEY]: "true" });
          expect(flag()).toBe(true);
        }
        expect(flag()).toBe(false);
      });
    });

    it("keeps the mode of each request separate across a site update", async () => {
      await withRequestContext(async () => {
        expect(siteMode()).toBe("normal");
        using _cutoff = withEnv({ READ_ONLY_FROM: "2000-01-01" });
        await withRequestContext(async () => {
          expect(siteMode()).toBe("read-only");
          using _update = withEnv({ UPDATE_IN_PROGRESS: "1" });
          expect(await withRequestContext(siteMode)).toBe("updating");
          expect(isUpdateInProgress()).toBe(false);
        });
        expect(isReadOnly()).toBe(false);
      });
    });

    describe("isReadOnly", () => {
      it("is false when READ_ONLY_FROM is unset", () => {
        expect(isReadOnly()).toBe(false);
      });

      it("is true when READ_ONLY_FROM is in the past", () => {
        process.env.READ_ONLY_FROM = isoFromNow(-DAY_MS);
        expect(isReadOnly()).toBe(true);
      });

      it("is false when READ_ONLY_FROM is in the future", () => {
        process.env.READ_ONLY_FROM = isoFromNow(DAY_MS * 30);
        expect(isReadOnly()).toBe(false);
      });

      it("is false when READ_ONLY_FROM is malformed (fail open)", () => {
        process.env.READ_ONLY_FROM = "not-a-date";
        expect(isReadOnly()).toBe(false);
        expect(invalidReadOnlyCutoffOrNull()).toBe("not-a-date");
      });

      it("invalidReadOnlyCutoffOrNull returns null when unset or valid", () => {
        expect(invalidReadOnlyCutoffOrNull()).toBeNull();
        using _env = withEnv({ READ_ONLY_FROM: isoFromNow(DAY_MS * 30) });
        expect(invalidReadOnlyCutoffOrNull()).toBeNull();
      });
    });

    describe("isUpdateInProgress", () => {
      it("is false when UPDATE_IN_PROGRESS is unset", () => {
        expect(isUpdateInProgress()).toBe(false);
      });

      it("is false when UPDATE_IN_PROGRESS is empty (a lifted flag)", () => {
        process.env.UPDATE_IN_PROGRESS = "";
        expect(isUpdateInProgress()).toBe(false);
      });

      it("is true when UPDATE_IN_PROGRESS is set", () => {
        process.env.UPDATE_IN_PROGRESS = "1";
        expect(isUpdateInProgress()).toBe(true);
      });

      it("puts the site into read-only mode", () => {
        process.env.UPDATE_IN_PROGRESS = "1";
        expect(isReadOnly()).toBe(true);
      });

      it("overrides a future READ_ONLY_FROM cutoff", () => {
        process.env.UPDATE_IN_PROGRESS = "1";
        process.env.READ_ONLY_FROM = isoFromNow(DAY_MS * 30);
        expect(isReadOnly()).toBe(true);
      });

      it("does not touch the READ_ONLY_FROM behaviour when unset", () => {
        process.env.READ_ONLY_FROM = isoFromNow(-DAY_MS);
        expect(isReadOnly()).toBe(true);
        delete process.env.READ_ONLY_FROM;
        expect(isReadOnly()).toBe(false);
      });
    });

    describe("isReadOnlyWarning", () => {
      it("is true when inside warning window", () => {
        process.env.READ_ONLY_FROM = isoFromNow(DAY_MS * 7);
        process.env.READ_ONLY_WARN_DAYS = "14";
        expect(isReadOnlyWarning()).toBe(true);
      });

      it("is false when outside warning window", () => {
        process.env.READ_ONLY_FROM = isoFromNow(DAY_MS * 30);
        process.env.READ_ONLY_WARN_DAYS = "14";
        expect(isReadOnlyWarning()).toBe(false);
      });

      it("is false when already read-only", () => {
        process.env.READ_ONLY_FROM = isoFromNow(-DAY_MS);
        expect(isReadOnlyWarning()).toBe(false);
      });

      it("is false when READ_ONLY_FROM is unset", () => {
        delete process.env.READ_ONLY_FROM;
        expect(isReadOnlyWarning()).toBe(false);
      });

      it("is false when READ_ONLY_FROM is in the past", () => {
        process.env.READ_ONLY_FROM = isoFromNow(-DAY_MS);
        expect(isReadOnlyWarning()).toBe(false);
      });
    });

    describe("getReadOnlyCutoffIso", () => {
      it("returns the ISO string when READ_ONLY_FROM is set", () => {
        const cutoff = isoFromNow(DAY_MS * 10);
        process.env.READ_ONLY_FROM = cutoff;
        expect(getReadOnlyCutoffIso()).toBe(cutoff);
      });

      it("returns null when READ_ONLY_FROM is unset", () => {
        delete process.env.READ_ONLY_FROM;
        expect(getReadOnlyCutoffIso()).toBeNull();
      });

      it("returns null when READ_ONLY_FROM is malformed", () => {
        process.env.READ_ONLY_FROM = "garbage";
        expect(getReadOnlyCutoffIso()).toBeNull();
      });
    });

    describe("getRenewalUrl", () => {
      it("returns the URL when RENEWAL_URL is set", () => {
        process.env.RENEWAL_URL = "https://example.com/renew/?t=abc";
        expect(getRenewalUrl()).toBe("https://example.com/renew/?t=abc");
      });

      it("returns null when RENEWAL_URL is unset", () => {
        delete process.env.RENEWAL_URL;
        expect(getRenewalUrl()).toBeNull();
      });
    });
  },
);

describe("parseWarnDays", () => {
  it("returns 14 when undefined", () => {
    expect(parseWarnDays(undefined)).toBe(14);
  });

  it("returns 14 when empty string", () => {
    expect(parseWarnDays("")).toBe(14);
  });

  it("returns the parsed value for valid input", () => {
    expect(parseWarnDays("7")).toBe(7);
  });

  it("returns 14 for zero", () => {
    expect(parseWarnDays("0")).toBe(14);
  });

  it("returns 14 for negative", () => {
    expect(parseWarnDays("-3")).toBe(14);
  });

  it("returns 14 for non-numeric", () => {
    expect(parseWarnDays("abc")).toBe(14);
  });

  it("respects custom default", () => {
    expect(parseWarnDays(undefined, 30)).toBe(30);
  });
});

describe("isReadOnlyFromCutoff", () => {
  it("returns true when now >= cutoff", () => {
    const now = Date.parse("2026-06-01T00:00:00Z");
    expect(isReadOnlyFromCutoff(now, "2026-06-01T00:00:00Z")).toBe(true);
  });

  it("returns true when now > cutoff", () => {
    const now = Date.parse("2026-07-01T00:00:00Z");
    expect(isReadOnlyFromCutoff(now, "2026-06-01T00:00:00Z")).toBe(true);
  });

  it("returns false when now < cutoff", () => {
    const now = Date.parse("2026-05-01T00:00:00Z");
    expect(isReadOnlyFromCutoff(now, "2026-06-01T00:00:00Z")).toBe(false);
  });

  it("returns false for unparseable cutoff", () => {
    expect(isReadOnlyFromCutoff(Date.now(), "not-a-date")).toBe(false);
  });
});

describe("isInWarningWindow", () => {
  const cutoff = "2026-07-01T00:00:00Z";
  const cutoffMs = Date.parse(cutoff);

  it("returns true when inside warning window", () => {
    const now = cutoffMs - 7 * DAY_MS;
    expect(isInWarningWindow(now, cutoff, 14)).toBe(true);
  });

  it("returns false when exactly at cutoff", () => {
    expect(isInWarningWindow(cutoffMs, cutoff, 14)).toBe(false);
  });

  it("returns false when outside warning window", () => {
    const now = cutoffMs - 15 * DAY_MS;
    expect(isInWarningWindow(now, cutoff, 14)).toBe(false);
  });

  it("returns false when now >= cutoff (already expired)", () => {
    const now = cutoffMs + DAY_MS;
    expect(isInWarningWindow(now, cutoff, 14)).toBe(false);
  });

  it("returns true at the exact boundary of warning window", () => {
    const now = cutoffMs - 14 * DAY_MS;
    expect(isInWarningWindow(now, cutoff, 14)).toBe(true);
  });

  it("returns false for unparseable cutoff", () => {
    expect(isInWarningWindow(Date.now(), "garbage", 14)).toBe(false);
  });
});
