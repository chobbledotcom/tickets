// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { symbolicHistory } from "#test/scripts/verify-models/support/history.ts";
import { registeredModel } from "#test/scripts/verify-models/support/registered-model.ts";

it("lets Stripe end a live plan but not reopen it, then records its last renewal", async () => {
  const data = await registeredModel("SubscriptionLifecycle").data();
  const { expectBlocked, expectEdge, safe, start } = symbolicHistory(data);
  const live = {
    movesSafe: true,
    paid: 0,
    provider: "active",
    recorded: 0,
    stored: "active",
  };
  expect(start(live)).toBe(true);
  const paid = expectEdge("ProviderStep", live, { paid: 1 });
  expect(start(paid)).toBe(false);
  expectBlocked("ProviderStep", paid, { paid: 0 });
  const ended = { provider: "canceled" };
  expectEdge("ProviderStep", live, { ...ended, paid: 1 });
  const behind = expectEdge("ProviderStep", paid, ended);
  expectBlocked("ProviderStep", behind, { provider: "active" });
  expectEdge("CommandStep", paid, ended);
  expect(safe({ ...behind, stored: "canceled" })).toBe(false);
  expectBlocked("CommandStep", behind, { stored: "canceled" });
  const done = expectEdge("CommandStep", behind, {
    recorded: 1,
    stored: "canceled",
  });
  expectBlocked("ProviderStep", done, { provider: "active" });
  expectEdge("CommandStep", done);
  expectBlocked("CommandStep", done, { recorded: 0, stored: "active" });
});
