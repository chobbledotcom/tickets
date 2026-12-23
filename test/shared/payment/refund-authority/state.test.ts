import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  armRefundSend,
  markRefundCompleted,
  markRefundLocalRecorded,
  markRefundObservationDue,
  readyRefund,
  rearmKeyedRefund,
  returnRefundToReady,
} from "#payment/refund-authority.ts";
import { readyRefundForTest } from "#test-utils/refund-authority.ts";

describe("payment > refund authority transitions", () => {
  it("sent-only transitions reject a ready refund", () => {
    const ready = readyRefundForTest("keyed");

    expect(() => markRefundObservationDue(ready, 120, 150)).toThrow(
      "Refund is not armed for observation",
    );
    expect(() => rearmKeyedRefund(ready, "request-one", 120, 150)).toThrow(
      "Refund is not armed for a keyed replay",
    );
  });

  it("a keyed generation carries its finite exact replay window", () => {
    const armed = armRefundSend(readyRefundForTest("keyed"), 120, 150);
    const observing = markRefundObservationDue(armed, 130, 170);

    const before = rearmKeyedRefund(observing, "request-one", 499, 530);
    const last = rearmKeyedRefund(before, "request-one", 500, 530);
    for (const [state, armedAt] of [
      [before, 499],
      [last, 500],
    ] as const) {
      expect(state).toMatchObject({
        armedAt,
        kind: "send_armed",
        request: {
          capability: "keyed",
          generation: 1,
          identityIndex: "request-one",
          replayUntil: 500,
        },
      });
    }
    for (const state of [observing, last]) {
      expect(() =>
        rearmKeyedRefund(state, "another-request", 500, 530),
      ).toThrow("only its exact request");
      expect(() => rearmKeyedRefund(state, "request-one", 501, 530)).toThrow(
        "outside its replay window",
      );
    }
    expect(() =>
      readyRefund({
        evidenceRevision: 1,
        nextActionAt: 500,
        now: 501,
        request: {
          capability: "keyed",
          generation: 1,
          identityIndex: "expired-before-start",
          replayUntil: 500,
        },
      }),
    ).toThrow("cannot start outside its replay window");
  });

  it("a keyless send can never use the keyed replay transition", () => {
    const observing = markRefundObservationDue(
      armRefundSend(readyRefundForTest("keyless"), 120, 150),
      130,
      170,
    );

    expect(() => rearmKeyedRefund(observing, "request-one", 140, 170)).toThrow(
      "keyless",
    );
  });

  it("a conclusive not-sent answer is the only automatic way back to ready", () => {
    const observing = markRefundObservationDue(
      armRefundSend(readyRefundForTest("keyless"), 120, 150),
      130,
      170,
    );

    expect(returnRefundToReady(observing, 5, 180, 190)).toMatchObject({
      evidenceRevision: 5,
      kind: "ready",
      readyAt: 180,
      request: { generation: 1 },
    });
    expect(() =>
      returnRefundToReady(readyRefundForTest("keyless"), 5, 180, 190),
    ).toThrow("not armed");
  });

  it("completion and local recording are separate durable facts", () => {
    const completed = markRefundCompleted(
      readyRefundForTest("keyed"),
      140,
      "provider",
    );
    expect(completed.local).toEqual({ kind: "due", returnedAt: 140 });

    const recorded = markRefundLocalRecorded(completed, 160);
    expect(recorded.local).toEqual({
      kind: "recorded",
      recordedAt: 160,
      returnedAt: 140,
    });
    expect(() => markRefundLocalRecorded(recorded, 170)).toThrow(
      "not waiting for local recording",
    );
    expect(() => markRefundCompleted(completed, 170, "provider")).toThrow(
      "already completed",
    );
    expect(() => armRefundSend(completed, 170, 180)).toThrow(
      "not ready to arm",
    );
  });
});
