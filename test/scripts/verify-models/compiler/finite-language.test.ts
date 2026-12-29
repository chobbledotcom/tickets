import { expect } from "@std/expect";
import { join } from "@std/path";
import { it } from "@std/testing/bdd";
import { projectRoot } from "#scripts/project-root.ts";
import { finiteData } from "#scripts/verify-models/compiler/finite.ts";
import { parseModel } from "#scripts/verify-models/compiler/language.ts";
import { finiteSample } from "#scripts/verify-models/conformance/language.ts";
import { withModelDb } from "#scripts/verify-models/fixtures/db.ts";
import { bindNotificationFlagLease } from "#scripts/verify-models/models/notification-flag-lease/language.ts";
import { notificationMachine } from "#scripts/verify-models/models/notification-flag-lease/model.ts";
import { refundMachine } from "#scripts/verify-models/models/two-workers/model.ts";
import { readFinite } from "#test/scripts/verify-models/support/successors.ts";

type Edit = [from: string, to: string];

const change = (module: string, edits: Edit[]) => {
  const source = Deno.readTextFileSync(
    join(projectRoot, "verification", `${module}.model`),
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
  withModelDb(async () => {
    const text = change("NotificationFlagLease", edits);
    const machine = await notificationMachine("none", text);
    return readFinite(finiteData(text.module, machine));
  });

it("rejects a panel that loses a level even when no action needs it", () => {
  expect(() =>
    finiteSample((source) =>
      source
        .replace("low, middle and high", "low, middle and middle")
        .replace("middle or high", "middle or low"),
    ),
  ).toThrow("Panel levels must contain distinct values.");
});

it("rejects two level choices that produce the same step", () => {
  expect(() =>
    finiteSample((source) =>
      source.replace("middle or high", "middle or middle"),
    ),
  ).toThrow("Level choices must contain distinct values.");
});

it("limits expiry to the selected owner and changes the direction of the clock", () => {
  const { initial, moves } = workers([
    "If either run owns the row, change the lease from current to expired",
    "If the second run owns the row, change the lease from expired to current",
  ]);
  const live = { ...initial, owner: "w2", w2: "active" };
  expect(moves({ ...live, expired: true }, "Expire")).toEqual([live]);
  expect(moves(live, "Expire")).toEqual([]);
  expect(
    moves({ ...initial, expired: true, owner: "w1", w1: "active" }, "Expire"),
  ).toEqual([]);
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
    "and the lease is current, use",
    "and the lease is expired, use",
  ]);
  const live = { ...initial, owner: "w1", w1: "active" };
  const expired = { ...live, expired: true };
  const stolen = { ...live, owner: "w2", w2: "active" };
  expect(moves(live, "Take")).toEqual([stolen]);
  expect(moves(expired, "Take")).toEqual([expired]);
  expect(allowed(stolen)).toBe(false);
});

it("restricts takeover to the selected lease and writes both run stages on success", () => {
  const { initial, moves } = workers(
    ["when its lease is current or expired", "when its lease is expired"],
    [
      "make the run active and the lease current",
      "make the run done and the lease expired",
    ],
    ["mark the previous owner as replaced", "mark the previous owner as ready"],
  );
  const held = { ...initial, owner: "w1", w1: "active" };
  expect(moves(held, "Take")).toEqual([]);
  expect(moves({ ...held, expired: true }, "Take")).toEqual([
    { ...initial, expired: true, owner: "w2", w2: "done" },
  ]);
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

const bindFlags = (edit: Edit) =>
  bindNotificationFlagLease(change("NotificationFlagLease", [edit]));

it("refuses a positive flag in place of clear before the SQL observations", () => {
  for (const colour of ["online", "admin"]) {
    expect(() => bindFlags(["each clear or", `each ${colour} or`])).toThrow(
      /Observe all four pairs.*found 0/,
    );
  }
});

it("requires two different positive colours at the start", () => {
  expect(() =>
    bindFlags(["email flag is admin", "email flag is clear"]),
  ).toThrow(/email flag is clear.*found 0/);
  expect(() =>
    bindFlags(["webhook flag is online", "webhook flag is admin"]),
  ).toThrow("Initial notification colours must contain distinct values.");
});

it("returns the new colours from SQL but retains the independent colour bans", async () => {
  const { initial, moves, allowed } = await notifications(
    ["The email flag is admin", "The email flag is online"],
    ["The webhook flag is online", "The webhook flag is admin"],
    ["Let either recovery claim", "Let the second recovery claim"],
    ["Return at least one side", "Return both sides"],
  );
  const held = { email: 0, emailLease: "w2", webhooks: 0, webhooksLease: "w2" };
  expect(initial).toEqual({
    email: 1,
    emailLease: "none",
    webhooks: 2,
    webhooksLease: "none",
  });
  expect(allowed(initial)).toBe(false);
  expect(allowed({ ...held, email: 1, emailLease: "none" })).toBe(false);
  expect(allowed({ ...held, webhooks: 2, webhooksLease: "none" })).toBe(false);
  expect(moves(initial, "Claim")).toEqual([held]);
  expect(moves(held, "Restore")).toEqual([initial]);
  expect(moves({ ...held, emailLease: "w1" }, "Restore")).toEqual([]);
});

it("restricts a return to the selected recovery and records its new lease", async () => {
  const { moves, initial, allowed } = await notifications(
    ["Choose either recovery", "Choose the first recovery"],
    [
      "Mark each returned lease as unclaimed",
      "Mark each returned lease as sent",
    ],
    ["unless the lease is unclaimed", "unless the lease is sent"],
  );
  const held = { email: 0, emailLease: "w1", webhooks: 0, webhooksLease: "w2" };
  const returned = { ...held, email: 2, emailLease: "sent" };
  expect(moves(held, "Restore")).toEqual([returned]);
  expect(allowed(returned)).toBe(true);
  expect(allowed(initial)).toBe(false);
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
