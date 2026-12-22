import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { finiteData } from "#scripts/verify-models/finite.ts";
import { parseModel } from "#scripts/verify-models/language.ts";
import { notificationMachine } from "#scripts/verify-models/notification-flag-lease.ts";
import { withSubscriptionDb } from "#scripts/verify-models/subscriptions/environment.ts";
import { refundMachine } from "#scripts/verify-models/two-workers.ts";
import { readFinite } from "./successors.ts";

type Edit = [from: string, to: string];

const change = (module: string, edits: Edit[]) => {
  const source = Deno.readTextFileSync(
    new URL(`../../../verification/${module}.model`, import.meta.url),
  );
  return parseModel(
    module,
    edits.reduce((text, [from, to]) => text.replace(from, to), source),
  );
};

const workers = (...edits: Edit[]) => {
  const text = change("TwoWorkers", edits);
  return readFinite(finiteData(text.module, refundMachine("none", text)));
};

const notifications = (...edits: Edit[]) =>
  withSubscriptionDb(async () => {
    const text = change("NotificationFlagLease", edits);
    const machine = await notificationMachine("none", text);
    return readFinite(finiteData(text.module, machine));
  });

it("changes the start and the stage after a restart", () => {
  const { initial, moves } = workers(
    ["The first run is ready", "The first run is done"],
    ["Change a run from done to ready", "Change a run from done to replaced"],
  );
  expect(initial.w1).toBe("done");
  expect(moves(initial, "Take")).toEqual([
    { ...initial, owner: "w2", w2: "active" },
  ]);
  expect(moves(initial, "Restart")).toEqual([{ ...initial, w1: "replaced" }]);
});

it("moves the cutoff but keeps the production decision and the ownership law", () => {
  const { initial, moves, allowed } = workers([
    "If the lease is current, use",
    "If the lease is expired, use",
  ]);
  const live = { ...initial, owner: "w1", w1: "active" };
  const expired = { ...live, expired: true };
  const stolen = { ...live, owner: "w2", w2: "active" };
  expect(moves(live, "Take")).toEqual([stolen]);
  expect(moves(expired, "Take")).toEqual([expired]);
  expect(allowed(stolen)).toBe(false);
});

it("uses the selected settlement claim and checks the new owner requirement", () => {
  const { initial, moves, allowed } = workers(
    ["the run's own claim", "the owner's claim if present"],
    ["with the row must be active", "with the row must be ready"],
  );
  const row = { ...initial, owner: "w2", w1: "replaced" };
  const active = { ...row, w2: "active" };
  expect(allowed(row)).toBe(true);
  expect(allowed(active)).toBe(false);
  expect(moves(active, "Settle")).toEqual([
    { ...active, owner: "none", staleRelease: true, w1: "done" },
    { ...initial, w1: "replaced", w2: "done" },
  ]);
});

it("returns the new email colour from SQL but retains the independent colour ban", async () => {
  const { initial, moves, allowed } = await notifications(
    ["The email flag is admin", "The email flag is online"],
    ["Let either recovery claim", "Let the second recovery claim"],
    ["Return at least one side", "Return both sides"],
  );
  const held = { email: 0, emailLease: "w2", webhooks: 0, webhooksLease: "w2" };
  expect(initial.email).toBe(1);
  expect(allowed(initial)).toBe(false);
  expect(moves(initial, "Claim")).toEqual([held]);
  expect(moves(held, "Restore")).toEqual([initial]);
  expect(moves({ ...held, emailLease: "w1" }, "Restore")).toEqual([]);
});

it("changes send ownership, the result and the forbidden lease", async () => {
  const { initial, moves, allowed } = await notifications(
    ["Send one side at a time", "Send only the email"],
    ["a lease with either recovery", "a lease with the first recovery"],
    ["Mark the lease as sent", "Mark the lease as unclaimed"],
    ["When a lease is unclaimed", "When a lease is sent"],
  );
  const cleared = { ...initial, email: 0 };
  expect(moves(initial, "Send")).toEqual([cleared]);
  expect(moves({ ...cleared, emailLease: "w1" }, "Send")).toEqual([cleared]);
  expect(moves({ ...cleared, emailLease: "w2" }, "Send")).toEqual([]);
  expect(allowed(cleared)).toBe(true);
  expect(allowed({ ...cleared, emailLease: "sent" })).toBe(false);
});

it("rejects a real claim that disagrees with the selected threshold", async () => {
  await expect(notifications(["above zero", "above one"])).rejects.toThrow(
    "Incorrect notification claim.",
  );
});
