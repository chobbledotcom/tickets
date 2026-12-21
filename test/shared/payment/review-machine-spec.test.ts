/** Executes the whole payment-review table through the shared machine-spec
 * executors, then proves the review-specific halves: the reason list
 * matches the retirement rule, every reason both opens and retires, no
 * review event moves money, and every exported review function drives the
 * spec. */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { PAYMENT_REVIEW_RETIREMENT } from "#payment/review.ts";
import {
  REVIEW_EVENTS,
  REVIEW_NODES,
  REVIEW_REASONS,
  type ReviewEventId,
  type ReviewSlot,
  reviewNodeOf,
} from "#payment/review-machine-spec.ts";
import { requireValue } from "#shared/required-value.ts";
import { EXPECTED_MOVES } from "#test/shared/payment/review-machine-spec/expected-moves.ts";
import {
  registerConformanceSweep,
  registerDrivenExportsCheck,
  registerTableChecks,
} from "#test-utils/machine-spec.ts";

const runReview = (id: ReviewEventId, slot: ReviewSlot) =>
  requireValue(
    REVIEW_EVENTS.find((event) => event.id === id),
    `No review event for ${id}`,
  ).run(slot);

const REVIEW_SPEC = {
  events: REVIEW_EVENTS,
  // The machine-wide law: a move that keeps a case held (acknowledging)
  // keeps that exact case — same id, same reason — so an old form can
  // never end up pointing at a different disagreement.
  invariants: (source: ReviewSlot, result: ReviewSlot, cell: string): void => {
    if (source === undefined || result === undefined) return;
    expect(result.caseId, cell).toBe(source.caseId);
    expect(result.reason.kind, cell).toBe(source.reason.kind);
  },
  moves: EXPECTED_MOVES,
  nodeOf: reviewNodeOf,
  nodes: REVIEW_NODES,
};

const paymentSourceDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../src/shared/payment",
);

describe("the payment review table", () => {
  describe("cell conformance — every event against every stored shape", () => {
    registerConformanceSweep(REVIEW_SPEC);
  });

  describe("table shape", () => {
    registerTableChecks(REVIEW_SPEC, { events: 5, nodes: 3, shapes: 5 });
  });

  it("the reason list is exactly the retirement rule's own keys", () => {
    expect([...REVIEW_REASONS].sort()).toEqual(
      Object.keys(PAYMENT_REVIEW_RETIREMENT).sort(),
    );
  });

  it("every reason both opens and retires, labelled by its own rule", () => {
    const byId = new Map(REVIEW_EVENTS.map((event) => [event.id, event]));
    expect(byId.get("acknowledge")?.labelKey).toBe(
      "schema.review.edge.acknowledge",
    );
    for (const kind of REVIEW_REASONS) {
      const opens = byId.get(`open_${kind}`);
      const retires = byId.get(`retire_${kind}`);
      expect(opens?.labelKey, kind).toBe(`schema.review.reason.${kind}`);
      expect(retires?.labelKey, kind).toBe(
        `schema.review.evidence.${PAYMENT_REVIEW_RETIREMENT[kind]}`,
      );
    }
  });

  for (const kind of REVIEW_REASONS) {
    it(`keeps the ${kind} case until its own evidence arrives`, () => {
      const open = requireValue(
        runReview(`open_${kind}`, undefined),
        "The review did not open",
      );
      const original = { caseId: open.caseId, reason: { kind } };
      expect(open).toEqual(original);
      const seen = requireValue(
        runReview("acknowledge", open),
        "The acknowledgement removed the review",
      );
      const acknowledged = { ...original, acknowledgedAt: expect.any(String) };
      expect(open).toEqual(original);
      expect(seen).toEqual(acknowledged);

      const other =
        kind === "shared_reference"
          ? "partially_returned_obligation"
          : "shared_reference";
      for (const slot of [open, seen]) {
        const before = structuredClone(slot);
        expect(() => runReview(`retire_${other}`, slot)).toThrow(other);
        expect(slot).toEqual(before);
        for (const reason of REVIEW_REASONS) {
          expect(() => runReview(`open_${reason}`, slot)).toThrow(
            "cannot open",
          );
          expect(slot).toEqual(before);
        }
      }
      expect(() => runReview("acknowledge", seen)).toThrow("unseen");
      expect(seen).toEqual(acknowledged);
      const retired = runReview(`retire_${kind}`, seen);
      expect(reviewNodeOf(retired)).toBe("none");
      const next = requireValue(
        runReview(`open_${kind}`, retired),
        "The next review did not open",
      );
      expect(next.caseId).not.toBe(open.caseId);
    });
  }

  it("no review event moves money", () => {
    expect(REVIEW_EVENTS.filter(({ movesMoney }) => movesMoney)).toEqual([]);
  });

  registerDrivenExportsCheck(paymentSourceDir, "review-machine-spec.ts", [
    {
      file: "review.ts",
      notTransitions: {
        PaymentReviewCaseSchema:
          "the stored shape — validated where cases are read and written",
        PaymentReviewReasonSchema:
          "the reason shape — validated where cases are read and written",
      },
    },
  ]);
});
