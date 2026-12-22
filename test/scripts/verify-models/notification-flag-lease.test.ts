import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { once } from "#fp";
import { finiteControl, finiteHistory } from "./control-history.ts";
import { registeredModel } from "./registered-model.ts";
import { allowed, initialState, readMoves } from "./successors.ts";

const notification = registeredModel("NotificationFlagLease");
const data = once(notification.data);
const { controls } = notification;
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
  const expectStep = finiteHistory(await data());
  expectStep("Claim", [pending, held], [held, split]);
  expectStep("Restore", [held, pending], [split, pending]);
  expectStep(
    "Send",
    [pending, email],
    [pending, { ...email, emailLease: "none" }],
  );
});

it("an accepted recovery ends only its lease and cannot restore the sent side", async () => {
  const model = await data();
  const moves = readMoves(model);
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
  const moves = readMoves(await data());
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
  const model = await data();
  const moves = readMoves(model);
  expect(initialState(model)).toEqual(pending);
  expect(moves(pending)).toContainEqual(held);
  const choices = moves(held);
  expect(choices).toContainEqual(held);
  expect(choices).not.toContainEqual({ ...held, emailLease: "w2" });
  expect(choices).toContainEqual(retry);
  expect(choices).toContainEqual(pending);
  expect(moves(retry)).toContainEqual(split);
  expect(allowed(model, split)).toBe(true);
  expect(moves(split)).not.toContainEqual(pending);
  const sent = { ...split, webhooksLease: "sent" };
  expect(moves(split)).toContainEqual(sent);
  expect(moves(sent)).toContainEqual({
    ...retry,
    webhooksLease: "sent",
  });
});

it("a send clears only its own flag in either order", async () => {
  const moves = readMoves(await data());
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
  const model = await data();
  const leases = ["none", "w1", "w2", "sent"];
  const sides = [0, 1, 2].flatMap((flag) =>
    leases.map((lease) => ({ flag, lease })),
  );
  const states = sides.flatMap((mail) =>
    sides.map((hook) => ({
      email: mail.flag,
      emailLease: mail.lease,
      webhooks: hook.flag,
      webhooksLease: hook.lease,
    })),
  );
  const actions = ["Claim", "Restore", "Send"];
  const lost = await finiteControl(
    model,
    controls[0],
    states,
    actions,
    "Claim",
    (before, after) => ({ ...after, emailLease: before.emailLease }),
  );
  const wrong = await finiteControl(
    model,
    controls[1]!,
    states,
    actions,
    "Restore",
    (before, after) =>
      before.email === 0 && after.email === 2 ? { ...after, email: 1 } : after,
  );
  const dropped = { ...held, emailLease: "none" };
  const changed = { ...retry, email: 1 };
  expect(lost(pending)).toContainEqual(dropped);
  expect(wrong(held)).toContainEqual(changed);
  expect(allowed(model, dropped)).toBe(false);
  expect(allowed(model, changed)).toBe(false);
});
