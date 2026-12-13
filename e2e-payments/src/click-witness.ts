/**
 * The page-side click witness for replay-safe acting: it answers whether a
 * click may have dispatched, so a failed action is replayed only when the
 * witness proves the first attempt never reached the page. The actability
 * checks live here too: the witnessed attempt checks immediacy after an
 * ordinary failure, and the DOM fallback waits for a lazily mounted control
 * before acting.
 */

/** Resolve to true when a promise succeeds, or false when it rejects. */
const settles = (work: Promise<unknown>): Promise<boolean> =>
  work.then(() => true).catch(() => false);

/** Whether the control can honestly be acted on right now. */
const interactable = async (control: WitnessControl): Promise<boolean> =>
  (await control.isVisible()) && (await control.isEnabled());

/** Wait up to `timeoutMs` for a control to appear and be visible, then check
 * that it is enabled. Mirrors Playwright's click auto-wait on the frame-idle
 * DOM fallback without depending on compositor animation frames. */
export const waitForInteractable = async (
  control: WaitableControl,
  timeoutMs: number,
): Promise<boolean> => {
  const visible = await settles(
    control.waitFor({ state: "visible", timeout: timeoutMs }),
  );
  return visible && (await control.isEnabled());
};

/** The page-side shape the click witness stamps onto a control. */
type WitnessedElement = HTMLElement & { __e2eClickSeen?: boolean };

/** What the witness needs from a control: whether it can be acted on, and a
 * way to run a page-side function against the matched element. The element
 * reaches the page-side function untyped, so the witness narrows it once. */
export type WitnessControl = {
  isEnabled: () => Promise<boolean>;
  isVisible: () => Promise<boolean>;
  evaluate: <R>(fn: (element: unknown) => R | Promise<R>) => Promise<R>;
};

/** What the frame-idle fallback needs from a control: a bounded visibility wait
 * and an enabled check. */
export type WaitableControl = Pick<WitnessControl, "isEnabled"> & {
  waitFor: (options: { state: "visible"; timeout: number }) => Promise<void>;
};

/** Arm a page-side click witness on the control. The returned question is
 * whether the click may have dispatched — and a witness that cannot answer
 * (the element or its document is already gone, which navigation after a
 * dispatched submission causes) says yes, never "safe to replay". */
const armClickWitness = async (
  control: WitnessControl,
): Promise<() => Promise<boolean>> => {
  const armed = await settles(
    control.evaluate((element) => {
      const witnessed = element as WitnessedElement;
      const mark = (seen: boolean): void => {
        // single-assignment-ignore: stamps click-witness flag onto browser DOM element
        witnessed.__e2eClickSeen = seen;
      };
      mark(false);
      witnessed.addEventListener("click", () => mark(true), {
        capture: true,
        once: true,
      });
    }),
  );
  return () =>
    armed
      ? control
          .evaluate(
            (element) => (element as WitnessedElement).__e2eClickSeen !== false,
          )
          .catch(() => true)
      : Promise.resolve(true);
};

/** Arm the click witness and return the attempt that runs an ordinary action
 * under it: true when the action finished, false only for the one
 * replay-safe failure — the witness proves the click never dispatched and
 * the control is still interactable. Every other failure rethrows: replaying
 * a dispatched submission would act twice, and a second POST on a live
 * refund form moves real money. */
export const armWitnessedAttempt = async (
  control: WitnessControl,
): Promise<(ordinary: () => Promise<void>) => Promise<boolean>> => {
  const mayHaveDispatched = await armClickWitness(control);
  return async (ordinary) => {
    try {
      await ordinary();
      return true;
    } catch (error) {
      if (await mayHaveDispatched()) throw error;
      if (!(await interactable(control))) throw error;
      return false;
    }
  };
};
