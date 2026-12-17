import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import {
  beginPublicPageDeadline,
  notePublicPageChange,
  publicPageClock,
  publicPageNow,
  reachedPublicPageCutoff,
} from "#shared/public-page-deadline.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

describe("public-page-deadline", () => {
  it("records the earliest cutoff on the current request clock", async () => {
    using _time = new FakeTime(10_000);
    expect(publicPageClock()).toBe(undefined);
    expect(publicPageNow()).toBe(10_000);

    await withRequestContext(() => {
      const clock = beginPublicPageDeadline();
      expect(clock).toEqual({ at: 10_000, until: Number.POSITIVE_INFINITY });
      expect(publicPageClock()).toBe(clock);
      expect(publicPageNow()).toBe(10_000);

      expect(reachedPublicPageCutoff(10_000, 15_000)).toBe(false);
      expect(clock.until).toBe(15_000);

      notePublicPageChange(20_000);
      expect(clock.until).toBe(15_000);

      notePublicPageChange(12_000);
      expect(clock.until).toBe(12_000);

      expect(reachedPublicPageCutoff(15_000, 15_000)).toBe(true);
    });
  });
});
