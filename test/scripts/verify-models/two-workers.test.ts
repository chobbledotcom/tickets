import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { once } from "#fp";
import { type ClaimRequest, decideClaim } from "#payment/claim.ts";
import {
  EMPTY_ROW_STATE,
  type RefundClaim,
  type RefundClaimPhase,
} from "#payment/row-state.ts";
import {
  checkingClaimFor,
  claimHeldBy,
  grantClaim,
  settledRowState,
} from "#payment/row-transitions.ts";
import { finiteControls, finiteHistory } from "./control-history.ts";
import { registeredModel } from "./registered-model.ts";
import { readFinite } from "./successors.ts";

const { data, controls } = registeredModel("TwoWorkers");
const workers = once(async () => readFinite(await data()));
const initial = {
  expired: false,
  owner: "none",
  staleRelease: false,
  w1: "ready",
  w2: "ready",
};
const first = { ...initial, owner: "w1", w1: "active" };
const second = { ...initial, owner: "w2", w2: "active" };
const replaced = { ...second, w1: "replaced" };
const expired = { ...first, expired: true };
const completed = { ...replaced, owner: "none", w2: "done" };
const restarted = { ...completed, w2: "ready" };
const lost = { ...replaced, owner: "none", staleRelease: true, w1: "done" };
const stolen = { ...second, w1: "active" };

it("enables each worker action only at its own stage", async () => {
  const expectStep = finiteHistory(await workers());
  expectStep(
    "Expire",
    [first, expired],
    [initial, { ...initial, expired: true }],
  );
  expectStep("Take", [first, first], [first, stolen]);
  expectStep(
    "Take",
    [expired, replaced],
    [{ ...expired, w2: "done" }, replaced],
  );
  expectStep("Settle", [replaced, completed], [replaced, lost]);
  expectStep("Restart", [completed, restarted], [replaced, second]);
});

it("a completed worker must restart before it can take an expired claim", async () => {
  const { moves } = await workers();
  const finished = { ...initial, w2: "done" };
  const live = { ...first, w2: "done" };
  const blocked = { ...expired, w2: "done" };
  expect(moves(second, "Settle")).toEqual([finished]);
  expect(moves(finished, "Take")).toEqual([live]);
  expect(moves(live, "Expire")).toEqual([blocked]);
  expect(moves(blocked, "Take")).toEqual([]);
  expect(moves(blocked, "Restart")).toEqual([expired]);
  expect(moves(expired, "Take")).toEqual([replaced]);
});

it("either worker can start, but a live claim refuses a second worker", async () => {
  const model = await workers();
  const { moves } = model;
  expect(model.initial).toEqual(initial);
  expect(moves(initial)).toEqual([first, second]);
  for (const active of [first, second]) {
    expect(moves(active)).toEqual([
      { ...active, expired: true },
      { ...initial, [active.owner]: "done" },
      active,
    ]);
  }
});

it("expiry permits takeover but the old worker cannot release the new claim", async () => {
  const { moves } = await workers();
  expect(moves(expired)).toContainEqual(replaced);
  expect(moves(replaced)).toEqual([
    { ...replaced, expired: true },
    replaced,
    completed,
  ]);
});

it("changes only stale settlements or live takeovers across the worker domain", async () => {
  const model = await workers();
  const stages = ["ready", "active", "replaced", "done"];
  const check = finiteControls(
    model,
    {
      expired: [false, true],
      owner: ["none", "w1", "w2"],
      staleRelease: [false, true],
      w1: stages,
      w2: stages,
    },
    ["Expire", "Restart", "Settle", "Take"],
  );
  const stale = await check(controls[0], "Settle", (before, after) => {
    if (after.owner === "none") return after;
    const worker = before.owner === "w1" ? "w2" : "w1";
    return {
      ...before,
      [worker]: "done",
      expired: false,
      owner: "none",
      staleRelease: true,
    };
  });
  const early = await check(controls[1]!, "Take", (before, after) => {
    if (before.owner !== after.owner) return after;
    const worker = before.owner === "w1" ? "w2" : "w1";
    return { ...before, [worker]: "active", owner: worker };
  });
  expect(stale(replaced)).toContainEqual(lost);
  expect(early(first)).toContainEqual(stolen);
  expect(model.allowed(lost)).toBe(false);
  expect(model.allowed(stolen)).toBe(false);
});

it("refuses the displaced run before and after its replacement starts again", async () => {
  const { allowed, moves } = await workers();
  const bothDone = { ...completed, w1: "done" };
  expect(allowed(bothDone)).toBe(true);
  expect(allowed({ ...bothDone, staleRelease: true })).toBe(false);
  expect(moves(completed)).toEqual([restarted, completed]);
  expect(moves(restarted)).toEqual([restarted, replaced]);
  for (const state of [completed, restarted]) {
    expect(moves(state, "Settle")).toEqual([state]);
  }
  expect(moves(replaced, "Settle")).toEqual([replaced, completed]);
  expect(moves(bothDone, "Settle")).toEqual([]);
  expect(moves(initial, "Settle")).toEqual([]);
});

const REQUEST: ClaimRequest = { attendeeIds: [7], scope: "attendee_set" };
const W1_WRITTEN = "2026-01-01T00:00:00.000Z";
const W2_WRITTEN = "2026-01-02T00:00:00.000Z";
const RETURNED_AT = "2026-01-03T00:00:00.000Z";
const FAR_FUTURE = "2099-01-01T00:00:00.000Z";

const runClaim = (commandId: string, writtenAt: string): RefundClaim =>
  checkingClaimFor(REQUEST, commandId, writtenAt);
const w1Claim = runClaim("refund-run-a", W1_WRITTEN);
const w2Claim = runClaim("refund-run-b", W2_WRITTEN);

const w1Fence = {
  commandId: "refund-run-a",
  heldSince: W1_WRITTEN,
  phase: "checking" as RefundClaimPhase,
};

describe("refund worker fences", () => {
  it("the claim comparison refuses each omitted component on the real claim", () => {
    expect(claimHeldBy(w2Claim, w1Fence)).toBe(false);
    expect(
      claimHeldBy(w1Claim, {
        commandId: "refund-run-b",
        heldSince: W1_WRITTEN,
        phase: "checking",
      }),
    ).toBe(false);
    expect(
      claimHeldBy(w1Claim, {
        commandId: "refund-run-a",
        heldSince: W2_WRITTEN,
        phase: "checking",
      }),
    ).toBe(false);
    expect(
      claimHeldBy(w1Claim, {
        commandId: "refund-run-a",
        heldSince: W1_WRITTEN,
        phase: "other" as RefundClaimPhase,
      }),
    ).toBe(false);
    expect(claimHeldBy(w1Claim, w1Fence)).toBe(true);
  });

  it("only the current run can settle, even after its replacement finishes", () => {
    const underW1 = grantClaim(EMPTY_ROW_STATE, w1Claim);
    const underW2 = grantClaim(underW1, w2Claim);
    const settleW1 = (row: typeof EMPTY_ROW_STATE) =>
      settledRowState(row, { phase: "checking" }, w1Fence, RETURNED_AT);
    expect(settleW1(underW1)).toEqual(EMPTY_ROW_STATE);
    expect(settleW1(underW2)).toBeNull();
    expect(settleW1(EMPTY_ROW_STATE)).toBeNull();
  });

  it("a live replacement claim is not taken over until it expires", () => {
    expect(decideClaim(w2Claim, REQUEST, W2_WRITTEN)).toEqual({ kind: "held" });
    expect(decideClaim(w2Claim, REQUEST, FAR_FUTURE)).toEqual({
      kind: "resume",
    });
  });
});
