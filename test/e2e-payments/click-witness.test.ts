/**
 * The click witness, against fake controls: a stamping evaluate that arms the
 * page-side listener, and a read-back that answers whether the click may have
 * dispatched. Replay safety is what the harness stakes on the witness, so
 * every branch it carries is exercised here in-process.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import {
  armWitnessedAttempt,
  type WaitableControl,
  type WitnessControl,
  waitForInteractable,
} from "#e2e/click-witness.ts";

/** The fake page element the witness arms: the listener it registers is kept
 * so the test can simulate the visitor's click. */
type FakeElement = {
  clickListeners: (() => void)[];
  addEventListener: (type: string, listener: () => void) => void;
};

const fakeElement = (): FakeElement => {
  const element: FakeElement = {
    addEventListener: (_type, listener) => {
      element.clickListeners.push(listener);
    },
    clickListeners: [],
  };
  return element;
};

/** Simulate the visitor's click: the page-side listener marks the element. */
const click = (element: FakeElement): void => {
  for (const listener of element.clickListeners) listener();
};

/** A locator whose evaluate calls follow a script: each step either runs the
 * page-side function against the element, or fails like a vanished document. */
const scriptedLocator = (
  element: FakeElement,
  steps: readonly { fail?: boolean }[],
  visible = true,
  enabled = true,
): WitnessControl => {
  const queue = [...steps];
  return {
    evaluate: <R>(fn: (el: unknown) => R | Promise<R>) => {
      const step = queue.shift();
      if (step === undefined || step.fail) {
        return Promise.reject(new Error("the document is gone"));
      }
      return Promise.resolve(fn(element));
    },
    isEnabled: () => Promise.resolve(enabled),
    isVisible: () => Promise.resolve(visible),
  };
};

describe("waitForInteractable", () => {
  it("waits for a lazily mounted control and checks enabled", async () => {
    const waitFor = spy(
      (_opts: { state: "visible"; timeout: number }) => Promise.resolve(),
    );
    const isEnabled = spy(() => Promise.resolve(true));
    const control: WaitableControl = { isEnabled, waitFor };

    expect(await waitForInteractable(control, 15_000)).toBe(true);
    expect(waitFor.calls[0]?.args).toEqual([
      { state: "visible", timeout: 15_000 },
    ]);
    expect(isEnabled.calls).toHaveLength(1);
  });

  it("returns false when the control is visible but disabled", async () => {
    const control: WaitableControl = {
      isEnabled: () => Promise.resolve(false),
      waitFor: () => Promise.resolve(),
    };
    expect(await waitForInteractable(control, 15_000)).toBe(false);
  });

  it("returns false without checking enabled on timeout", async () => {
    const isEnabled = spy(() => Promise.resolve(true));
    const control: WaitableControl = {
      isEnabled,
      waitFor: () => Promise.reject(new Error("timed out")),
    };
    expect(await waitForInteractable(control, 15_000)).toBe(false);
    expect(isEnabled.calls).toHaveLength(0);
  });
});

describe("armWitnessedAttempt", () => {
  it("a finished ordinary action reports success and is not replayed", async () => {
    const attempt = await armWitnessedAttempt(
      scriptedLocator(fakeElement(), [{}, {}]),
    );
    let acted = 0;
    expect(
      await attempt(() => {
        acted += 1;
        return Promise.resolve();
      }),
    ).toBe(true);
    expect(acted).toBe(1);
  });

  it("a click the witness saw is never replayed", async () => {
    const element = fakeElement();
    const attempt = await armWitnessedAttempt(
      scriptedLocator(element, [{}, {}]),
    );
    const failure = new Error("the ordinary action failed");
    await expect(
      attempt(() => {
        click(element);
        return Promise.reject(failure);
      }),
    ).rejects.toBe(failure);
  });

  it("an undispatched click on a live control replays exactly once", async () => {
    const element = fakeElement();
    const attempt = await armWitnessedAttempt(
      scriptedLocator(element, [{}, {}]),
    );
    let acted = 0;
    const ordinary = () => {
      acted += 1;
      return Promise.reject(new Error("the pointer wait gave up"));
    };
    expect(await attempt(ordinary)).toBe(false);
    expect(acted).toBe(1);
  });

  for (const [label, visible, enabled] of [
    ["gone", false, true],
    ["disabled", true, false],
  ] as const) {
    it(`an undispatched click on a ${label} control rethrows`, async () => {
      const element = fakeElement();
      const attempt = await armWitnessedAttempt(
        scriptedLocator(element, [{}, {}], visible, enabled),
      );
      const err = new Error("the pointer wait gave up");
      await expect(attempt(() => Promise.reject(err))).rejects.toBe(err);
    });
  }

  it("a witness that could not arm answers may-have-dispatched", async () => {
    const attempt = await armWitnessedAttempt(
      scriptedLocator(fakeElement(), [{ fail: true }]),
    );
    const failure = new Error("the pointer wait gave up");
    await expect(attempt(() => Promise.reject(failure))).rejects.toBe(failure);
  });

  it("a read-back that fails answers may-have-dispatched", async () => {
    const element = fakeElement();
    const attempt = await armWitnessedAttempt(
      scriptedLocator(element, [{}, { fail: true }]),
    );
    const failure = new Error("the pointer wait gave up");
    await expect(attempt(() => Promise.reject(failure))).rejects.toBe(failure);
  });
});
