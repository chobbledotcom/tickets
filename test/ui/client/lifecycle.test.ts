import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { stateCell } from "#shared/fp-cells.ts";
import {
  createAbortSlot,
  createCoalescedRunner,
  createRequestGate,
  createTimerSlot,
} from "#src/ui/client/lifecycle.ts";

describe("client lifecycle helpers", () => {
  it("createTimerSlot replaces pending timers and clears cleanly", () => {
    using time = new FakeTime();
    const slot = createTimerSlot();
    const fired = stateCell<string[]>([]);
    const record = (label: string): void => {
      fired.update((list) => [...list, label]);
    };

    slot.cancel();
    slot.schedule(() => record("first"), 100);
    slot.schedule(() => record("second"), 100);
    time.tick(100);
    expect(fired.get()).toEqual(["second"]);

    slot.schedule(() => record("cancelled"), 100);
    slot.cancel();
    time.tick(200);
    expect(fired.get()).toEqual(["second"]);
  });

  it("createAbortSlot aborts replaced requests and tracks the active handle", () => {
    const slot = createAbortSlot();
    expect(slot.isActive()).toBe(false);
    expect(slot.abort()).toBe(false);

    const first = slot.replace();
    expect(slot.isActive()).toBe(true);
    expect(first.signal.aborted).toBe(false);

    const second = slot.replace();
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(slot.finish(first)).toBe(false);
    expect(slot.isActive()).toBe(true);

    expect(slot.finish(second)).toBe(true);
    expect(slot.isActive()).toBe(false);

    const third = slot.replace();
    expect(slot.abort()).toBe(true);
    expect(third.signal.aborted).toBe(true);
    expect(slot.isActive()).toBe(false);
  });

  it("createRequestGate marks only the most recent token current", () => {
    const gate = createRequestGate();
    const first = gate.next();
    expect(gate.isCurrent(first)).toBe(true);

    const second = gate.next();
    expect(gate.isCurrent(first)).toBe(false);
    expect(gate.isCurrent(second)).toBe(true);
  });

  it("createCoalescedRunner runs once per burst and recovers after rejection", async () => {
    const runs = stateCell(0);
    const gate = stateCell<PromiseWithResolvers<void> | null>(null);
    const failNext = stateCell(false);

    const trigger = createCoalescedRunner(async () => {
      runs.update((n) => n + 1);
      if (failNext.get()) {
        failNext.write(false);
        throw new Error("boom");
      }
      const pending = gate.get();
      if (pending !== null) {
        gate.write(null);
        await pending.promise;
      }
    });

    const blocker = Promise.withResolvers<void>();
    gate.write(blocker);
    const firstRun = trigger();
    await trigger();
    await trigger();
    expect(runs.get()).toBe(1);

    blocker.resolve();
    await firstRun;
    expect(runs.get()).toBe(2);

    failNext.write(true);
    await expect(trigger()).rejects.toThrow("boom");
    await trigger();
    expect(runs.get()).toBe(4);
  });
});
