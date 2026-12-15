import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  UpdatePageCheckError,
  waitForBeginPropagation,
} from "#shared/update-guard.ts";
import { SiteNotActivatedError } from "#shared/update-page-markers.ts";
import { fakeClock, page } from "#test-utils/_shared-site-update.ts";

/** Run a begin wait whose every page check fails with `failure`, on a
 * stepped clock. Returns the caught error, the check marks, the log lines,
 * the revert count, and the clock, so each abort test pins its own slice. */
const failedBeginWait = async (
  failure: () => Promise<string>,
  revert: () => Promise<void> = () => Promise.resolve(),
): Promise<{
  clock: ReturnType<typeof fakeClock>;
  error: unknown;
  marks: number[];
  reverts: number;
  seen: string[];
}> => {
  const clock = fakeClock();
  const marks: number[] = [];
  const seen: string[] = [];
  let reverts = 0;
  const error = await waitForBeginPropagation(
    {
      fetchPage: () => {
        marks.push(clock.now());
        return failure();
      },
      log: (message) => seen.push(message),
      now: clock.now,
      skipWhenUnsupported: true,
      sleep: clock.sleep,
    },
    () => {
      reverts += 1;
      return revert();
    },
  ).catch((caught: unknown) => caught);
  return { clock, error, marks, reverts, seen };
};

describe("waitForBeginPropagation", () => {
  it("checks at the 10, 30, and 60 second marks and reverts on a run-out", async () => {
    const { error, marks, reverts, seen } = await failedBeginWait(() =>
      Promise.resolve(page("supported")),
    );
    // Three single checks after quiet gaps: no check at t=0, no polling
    // between the marks.
    expect(marks).toEqual([10_000, 30_000, 60_000]);
    expect(reverts).toBe(1);
    expect(seen).toEqual([
      "The site still does not show its update page 10 seconds after the flag was set.",
      "The site still does not show its update page 30 seconds after the flag was set.",
      "The site still does not show its update page 60 seconds after the flag was set.",
    ]);
    expect((error as Error).message).toMatch(
      /The flag was removed, so the site accepts writes again/,
    );
  });

  it("an update page at any mark ends the wait cleanly", async () => {
    const clock = fakeClock();
    const marks: number[] = [];
    let reverts = 0;
    await waitForBeginPropagation(
      {
        fetchPage: () => {
          marks.push(clock.now());
          return Promise.resolve(
            marks.length === 1 ? page("supported") : page("active"),
          );
        },
        now: clock.now,
        skipWhenUnsupported: true,
        sleep: clock.sleep,
      },
      () => {
        reverts += 1;
        return Promise.resolve();
      },
    );
    expect(marks).toEqual([10_000, 30_000]);
    expect(reverts).toBe(0);
  });

  it("reports a removal failure alongside the run-out", async () => {
    const { error } = await failedBeginWait(
      () => Promise.resolve(page("supported")),
      () => Promise.reject(new Error("the delete failed")),
    );
    expect((error as Error).message).toMatch(/within 60 seconds/);
    expect((error as Error).message).toMatch(
      /Removing the flag failed: the delete failed, so UPDATE_IN_PROGRESS may still be set/,
    );
  });

  it("a failed first check aborts the begin wait before the later marks", async () => {
    // The user's failing run: the site's host did not resolve, and the old
    // schedule repeated that failure at every mark for a minute before it
    // gave up.
    const { clock, error, marks, reverts, seen } = await failedBeginWait(() =>
      Promise.reject(
        new TypeError(
          "error sending request for url (https://null/read-only): client error (Connect): dns error: failed to lookup address information: Temporary failure in name resolution",
        ),
      ),
    );
    // One check at the 10 second mark, then the abort: the 30 and 60
    // second marks never elapse, no run-out message appears, and the
    // revert happened before the error left the wait.
    expect(marks).toEqual([10_000]);
    expect(clock.now()).toBe(10_000);
    expect(seen).toEqual([]);
    expect(reverts).toBe(1);
    expect((error as Error).message).toMatch(
      /The last page check failed: error sending request for url \(https:\/\/null\/read-only\)/,
    );
    expect((error as Error).message).toMatch(
      /The flag was removed, so the site accepts writes again/,
    );
    expect((error as Error).message).not.toMatch(/within 60 seconds/);
  });

  it("a failed check's abort reports a removal failure alongside", async () => {
    const { error } = await failedBeginWait(
      () => Promise.reject(new Error("network down")),
      () => Promise.reject(new Error("the delete failed")),
    );
    expect((error as Error).message).toMatch(
      /Removing the flag failed: the delete failed, so UPDATE_IN_PROGRESS may still be set/,
    );
    expect((error as Error).message).toMatch(
      /The last page check failed: network down/,
    );
    expect((error as Error).message).not.toMatch(/within 60 seconds/);
  });

  it("keeps checking after a 503 instead of skipping the wait", async () => {
    // A 503 says the site answered, not that its build predates update
    // mode. The wait keeps its marks, then reverts the flag.
    const { clock, error, marks, reverts, seen } = await failedBeginWait(() =>
      Promise.reject(new UpdatePageCheckError(503)),
    );
    expect(marks).toEqual([10_000, 30_000, 60_000]);
    expect(clock.now()).toBe(60_000);
    expect(reverts).toBe(1);
    expect(seen).toEqual([
      "The site still does not show its update page 10 seconds after the flag was set.",
      "The site still does not show its update page 30 seconds after the flag was set.",
      "The site still does not show its update page 60 seconds after the flag was set.",
    ]);
    expect((error as Error).message).toMatch(/within 60 seconds/);
    expect((error as Error).message).toMatch(
      /The flag was removed, so the site accepts writes again/,
    );
    expect((error as Error).message).toMatch(
      /The site kept answering HTTP 503, so it is not ready yet/,
    );
  });

  it("skips a build that predates update mode", async () => {
    const { clock, reverts } = await failedBeginWait(() =>
      Promise.resolve(page("unsupported")),
    );
    expect(clock.now()).toBe(10_000);
    expect(reverts).toBe(0);
  });

  it("skips a not-activated site and removes the flag", async () => {
    const { clock, error, reverts, seen } = await failedBeginWait(() =>
      Promise.reject(new SiteNotActivatedError()),
    );
    // One check at the first mark, then the skip. The flag is removed so a
    // later activation does not start read-only.
    expect(clock.now()).toBe(10_000);
    expect(error).toBe(undefined);
    expect(reverts).toBe(1);
    expect(seen).toEqual([
      "The site is not activated, so it has no live page and accepts no writes. The deploy skips the update wait.",
    ]);
  });
});
