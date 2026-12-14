import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import {
  paidSquareHandle,
  plantedCheckoutStates,
  plantedCheckoutsDueForRecovery,
  plantRetentionCheckouts,
  plantSquareOrders,
  readSquareOrder,
  runScheduledMaintenance,
} from "#test/specs/support/retention.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";

Given(
  "an old finished SumUp checkout, an equally old one still waiting to hear, and a recent finished one",
  function (this: TicketsWorld): Promise<void> {
    return plantRetentionCheckouts(this);
  },
);

When(
  "scheduled maintenance runs",
  function (this: TicketsWorld): Promise<void> {
    return runScheduledMaintenance(this);
  },
);

Then(
  "the old finished checkout is gone",
  async function (this: TicketsWorld): Promise<void> {
    expect((await plantedCheckoutStates()).get("old-finished")).toBe(undefined);
  },
);

Then(
  "the waiting checkout is still there, still due for its next check",
  async function (this: TicketsWorld): Promise<void> {
    expect((await plantedCheckoutStates()).get("old-waiting")).toBe("waiting");
    assertArrayIncludes(await plantedCheckoutsDueForRecovery(), [
      "prune-old-waiting",
    ]);
  },
);

Then(
  "the recent checkout is still there",
  async function (this: TicketsWorld): Promise<void> {
    expect((await plantedCheckoutStates()).get("recent-finished")).toBe(
      "finished",
    );
  },
);

Given(
  "Square has reported a paid checkout still inside its retry window, and another order is past that window",
  async function (this: TicketsWorld): Promise<void> {
    await plantSquareOrders(this);
    expect(await paidSquareHandle()).toBeNull();
  },
);

Then(
  "the paid checkout's answers stay locked in its order",
  async function (this: TicketsWorld): Promise<void> {
    expect(await readSquareOrder(this, "paid")).toEqual({
      record: {
        checkout_text_answers: JSON.stringify({
          booking: [{ questionId: 3, text: "Arriving late" }],
          lines: [],
        }),
      },
      status: "opened",
    });
  },
);

Then(
  "the order past its retry window is removed",
  async function (this: TicketsWorld): Promise<void> {
    expect(await readSquareOrder(this, "expired")).toEqual({
      status: "missing",
    });
  },
);
