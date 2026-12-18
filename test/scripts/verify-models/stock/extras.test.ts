// test-groups: run-alone
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { registeredModel } from "#test/scripts/verify-models/registered-model.ts";
import { records } from "#test-utils/tla-data.ts";

const model = registeredModel("StockRecordExtras");

describe("StockRecordExtras model data", () => {
  it("records clean attachment facts for both stock target kinds", async () => {
    const facts = records(await model.data(), "AttachmentFacts");
    expect(facts).toEqual([
      {
        changed: false,
        imagesAfterDelete: 0,
        kind: "stock_item",
        laterImageUse: false,
        laterNote: false,
        notesAfterDelete: 0,
        optionsAfterDelete: 0,
        staleOutcome: "stale",
      },
      {
        changed: false,
        imagesAfterDelete: 0,
        kind: "stock_location",
        laterImageUse: false,
        laterNote: false,
        notesAfterDelete: 0,
        optionsAfterDelete: 0,
        staleOutcome: "stale",
      },
    ]);
  });

  it("corrupts the stock_item fact in every declared negative control", async () => {
    const [stale, leftover, lateNote] = model.controls;
    expect(stale).not.toBeUndefined();
    expect(leftover).not.toBeUndefined();
    expect(lateNote).not.toBeUndefined();
    expect(
      records(await stale!.data(), "AttachmentFacts").find(
        (fact) => fact.kind === "stock_item",
      ),
    ).toMatchObject({ changed: true, staleOutcome: "written" });
    expect(
      records(await leftover!.data(), "AttachmentFacts").find(
        (fact) => fact.kind === "stock_item",
      ),
    ).toMatchObject({ imagesAfterDelete: 1 });
    expect(
      records(await lateNote!.data(), "AttachmentFacts").find(
        (fact) => fact.kind === "stock_item",
      ),
    ).toMatchObject({ laterNote: true, notesAfterDelete: 1 });
  });
});
