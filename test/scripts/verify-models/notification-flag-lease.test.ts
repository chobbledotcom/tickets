import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { registeredModel } from "./registered-model.ts";
import { allowed, initialState, successors } from "./successors.ts";

const { data, controls } = registeredModel("NotificationFlagLease");
const pending = {
  email: 2,
  emailLease: "none",
  webhooks: 1,
  webhooksLease: "none",
};
const held = { email: 0, emailLease: "w1", webhooks: 0, webhooksLease: "w1" };
const retry = { ...held, email: 2, emailLease: "none" };

it("a second recovery can take only the side that the first restored", async () => {
  const model = await data();
  expect(initialState(model)).toEqual(pending);
  expect(successors(model, pending)).toContainEqual(held);
  const choices = successors(model, held);
  expect(choices).toContainEqual(held);
  expect(choices).not.toContainEqual({ ...held, emailLease: "w2" });
  expect(choices).toContainEqual(retry);
  expect(choices).toContainEqual(pending);
  const split = { ...held, emailLease: "w2" };
  expect(successors(model, retry)).toContainEqual(split);
  expect(allowed(model, split)).toBe(true);
  expect(successors(model, split)).not.toContainEqual(pending);
  const sent = { ...split, webhooksLease: "sent" };
  expect(successors(model, split)).toContainEqual(sent);
  expect(successors(model, sent)).toContainEqual({
    ...retry,
    webhooksLease: "sent",
  });
});

it("a send clears only its own flag in either order", async () => {
  const model = await data();
  const email = { ...pending, email: 0, emailLease: "sent" };
  const hook = { ...pending, webhooks: 0, webhooksLease: "sent" };
  expect(successors(model, pending)).toEqual(
    expect.arrayContaining([email, hook]),
  );
  for (const first of [email, hook]) {
    expect(successors(model, first)).toContainEqual({
      ...email,
      webhooks: 0,
      webhooksLease: "sent",
    });
  }
});

it("lost claim results and wrong restore arguments reach the state after the write", async () => {
  const lost = await controls[0].data();
  const dropped = { ...held, emailLease: "none" };
  expect(successors(lost, pending)).toContainEqual(dropped);
  expect(allowed(lost, dropped)).toBe(false);
  const wrong = await controls[1]!.data();
  const changed = { ...retry, email: 1 };
  expect(successors(wrong, held)).toContainEqual(changed);
  expect(allowed(wrong, changed)).toBe(false);
});
