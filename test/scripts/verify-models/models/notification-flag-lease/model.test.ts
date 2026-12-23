import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { once } from "#fp";
import {
  finiteControls,
  finiteHistory,
} from "#test/scripts/verify-models/support/control-history.ts";
import { registeredModel } from "#test/scripts/verify-models/support/registered-model.ts";
import { readFinite } from "#test/scripts/verify-models/support/successors.ts";

const { data, controls } = registeredModel("NotificationFlagLease");
const notification = once(async () => readFinite(await data()));
const pending = {
  email: 2,
  emailLease: "none",
  webhooks: 1,
  webhooksLease: "none",
};
const held = { email: 0, emailLease: "w1", webhooks: 0, webhooksLease: "w1" };
const retry = { ...held, email: 2, emailLease: "none" };
const split = { ...held, emailLease: "w2" };
const email = { ...pending, email: 0, emailLease: "sent" };

it("claims both sides, restores only its leases and sends one side at a time", async () => {
  const expectStep = finiteHistory(await notification());
  expectStep("Claim", [pending, held], [held, split]);
  expectStep("Restore", [held, pending], [split, pending]);
  expectStep(
    "Send",
    [pending, email],
    [pending, { ...email, emailLease: "none" }],
  );
});

it("an accepted recovery ends only its lease and cannot restore the sent side", async () => {
  const model = await notification();
  const { moves } = model;
  const sent = { ...held, webhooksLease: "sent" };
  const restored = { ...retry, webhooksLease: "sent" };
  const expectStep = finiteHistory(model);
  expectStep("Send", [held, sent], [held, { ...held, webhooksLease: "none" }]);
  expectStep("Restore", [sent, restored], [sent, pending]);
  expect(moves(sent, "Restore")).toEqual([restored]);
  expect(moves(restored, "Claim")).toEqual([
    sent,
    { ...sent, emailLease: "w2" },
  ]);
});

it("a recovery returns the captured colour for either side alone or both together", async () => {
  const { moves } = await notification();
  const hookRetry = { ...held, webhooks: 1, webhooksLease: "none" };
  expect(moves(pending, "Claim")).toContainEqual(held);
  expect(moves(held, "Restore")).toEqual(
    expect.arrayContaining([retry, hookRetry, pending]),
  );
  for (const partial of [retry, hookRetry]) {
    expect(moves(partial, "Restore")).toEqual([pending]);
    expect(moves(partial, "Claim")).toContainEqual(held);
  }
});

it("a second recovery can take only the side that the first restored", async () => {
  const { initial, allowed, moves } = await notification();
  expect(initial).toEqual(pending);
  expect(moves(pending)).toContainEqual(held);
  const choices = moves(held);
  expect(choices).toContainEqual(held);
  expect(choices).not.toContainEqual({ ...held, emailLease: "w2" });
  expect(choices).toContainEqual(retry);
  expect(choices).toContainEqual(pending);
  expect(moves(retry)).toContainEqual(split);
  expect(allowed(split)).toBe(true);
  expect(moves(split)).not.toContainEqual(pending);
  const sent = { ...split, webhooksLease: "sent" };
  expect(moves(split)).toContainEqual(sent);
  expect(moves(sent)).toContainEqual({
    ...retry,
    webhooksLease: "sent",
  });
});

it("a send clears only its own flag in either order", async () => {
  const { moves } = await notification();
  const hook = { ...pending, webhooks: 0, webhooksLease: "sent" };
  expect(moves(pending)).toEqual(expect.arrayContaining([email, hook]));
  for (const first of [email, hook]) {
    expect(moves(first)).toContainEqual({
      ...email,
      webhooks: 0,
      webhooksLease: "sent",
    });
  }
});

it("lost claim results and wrong restore arguments reach the state after the write", async () => {
  const model = await notification();
  const leases = ["none", "w1", "w2", "sent"];
  const flags = [0, 1, 2];
  const check = finiteControls(
    model,
    {
      email: flags,
      emailLease: leases,
      webhooks: flags,
      webhooksLease: leases,
    },
    ["Claim", "Restore", "Send"],
  );
  const lost = await check(controls[0], "Claim", (before, after) => ({
    ...after,
    emailLease: before.emailLease!,
  }));
  const wrong = await check(controls[1]!, "Restore", (before, after) =>
    before.email === 0 && after.email === 2 ? { ...after, email: 1 } : after,
  );
  const dropped = { ...held, emailLease: "none" };
  const changed = { ...retry, email: 1 };
  expect(lost(pending)).toContainEqual(dropped);
  expect(wrong(held)).toContainEqual(changed);
  expect(model.allowed(dropped)).toBe(false);
  expect(model.allowed(changed)).toBe(false);
});
