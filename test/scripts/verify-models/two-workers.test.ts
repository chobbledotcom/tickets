import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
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
import { registeredModel } from "./registered-model.ts";
import { allowed, initialState, successors } from "./successors.ts";

const { data, controls } = registeredModel("TwoWorkers");
const initial = { expired: false, owner: "none", w1: "ready", w2: "ready" };
const first = { ...initial, owner: "w1", w1: "active" };
const second = { ...initial, owner: "w2", w2: "active" };
const replaced = { ...second, w1: "replaced" };

it("either worker can start, but a live claim refuses a second worker", async () => {
  const model = await data();
  expect(initialState(model)).toEqual(initial);
  expect(successors(model, initial)).toEqual([first, second]);
  for (const active of [first, second]) {
    const completed = { ...initial, [active.owner]: "done" };
    expect(successors(model, active)).toEqual([
      { ...active, expired: true },
      completed,
      active,
    ]);
  }
});

it("expiry permits takeover but the old worker cannot release the new claim", async () => {
  const model = await data();
  expect(successors(model, { ...first, expired: true })).toContainEqual(
    replaced,
  );
  expect(successors(model, replaced)).toEqual([
    { ...replaced, expired: true },
    replaced,
    { ...replaced, owner: "none", w2: "done" },
  ]);
  const lost = { ...replaced, owner: "none", w1: "done" };
  expect(allowed(model, replaced)).toBe(true);
  expect(allowed(model, lost)).toBe(false);
  expect(successors(await controls[0].data(), replaced)).toContainEqual(lost);
  expect(successors(await controls[1]!.data(), first)).toContainEqual({
    ...second,
    w1: "active",
  });
});

it("lets a fresh run take the row repeatedly while the displaced run can still return", async () => {
  const model = await data();
  const afterSettle = { ...replaced, owner: "none", w2: "done" };
  const nextRun = { ...afterSettle, w2: "ready" };
  expect(successors(model, afterSettle)).toEqual([nextRun]);
  expect(successors(model, nextRun)).toEqual([replaced]);
  expect(successors(model, replaced)).toContainEqual(replaced);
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

  it("the row transition leaves the replacement claim untouched", () => {
    const underW2 = grantClaim(EMPTY_ROW_STATE, w2Claim);
    expect(
      settledRowState(
        underW2,
        { phase: "checking" },
        { commandId: w1Fence.commandId, heldSince: w1Fence.heldSince },
        RETURNED_AT,
      ),
    ).toBeNull();
    expect(
      settledRowState(
        grantClaim(EMPTY_ROW_STATE, w1Claim),
        { phase: "checking" },
        { commandId: w1Fence.commandId, heldSince: w1Fence.heldSince },
        RETURNED_AT,
      ),
    ).not.toBeNull();
  });

  it("a live replacement claim is not taken over until it expires", () => {
    expect(decideClaim(w2Claim, REQUEST, W2_WRITTEN)).toEqual({ kind: "held" });
    expect(decideClaim(w2Claim, REQUEST, FAR_FUTURE)).toEqual({
      kind: "resume",
    });
  });
});
