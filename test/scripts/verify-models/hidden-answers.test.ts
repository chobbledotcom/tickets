import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import { observeHiddenAnswers } from "#scripts/verify-models/hidden-answers.ts";
import { registeredModel } from "./registered-model.ts";

const { data: hiddenAnswersModelData, controls } =
  registeredModel("HiddenAnswers");
const [bookedDeleteData, staleSnapshotDeleteData, missedHiddenWarningData] =
  controls.map((control) => control.data);

describe("hidden answers model producer", () => {
  test("observes every state and snapshot with consistent warning and delete outcomes", async () => {
    const { deleteFacts, warningFacts } = await observeHiddenAnswers();

    expect(warningFacts).toHaveLength(12);
    expect(deleteFacts).toHaveLength(36);

    const clearedHidden = warningFacts.find(
      (fact) =>
        fact.qty === 1 && fact.current === "none" && fact.original === "v1",
    );
    expect(clearedHidden).toEqual({
      current: "none",
      hiddenCount: 1,
      inBooked: false,
      inHidden: true,
      original: "v1",
      qty: 1,
    });

    const deleteCases = [
      {
        current: "v2",
        currentAfter: "v2",
        deletedRows: 0,
        original: "v1",
        originalAfter: "v1",
        qty: 1,
        snapshot: "v1",
      },
      {
        current: "v1",
        currentAfter: "none",
        deletedRows: 2,
        original: "v1",
        originalAfter: "none",
        qty: 1,
        snapshot: "v1",
      },
    ] as const;
    for (const expected of deleteCases) {
      const found = deleteFacts.find(
        (fact) =>
          fact.qty === expected.qty &&
          fact.current === expected.current &&
          fact.original === expected.original &&
          fact.snapshot === expected.snapshot,
      );
      expect(found).toEqual(expected);
    }
  });

  test("emits the HiddenAnswersData TLA module and distinct negative controls", async () => {
    const clean = await hiddenAnswersModelData();
    const booked = await bookedDeleteData!();
    const stale = await staleSnapshotDeleteData!();
    const missed = await missedHiddenWarningData!();

    expect(clean).toContain("MODULE HiddenAnswersData");
    expect(clean).toContain("WarningFacts ==");
    expect(clean).toContain("DeleteFacts ==");
    expect(booked).not.toBe(clean);
    expect(stale).not.toBe(clean);
    expect(missed).not.toBe(clean);
  });
});
