// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { observeRecordExtras } from "#scripts/verify-models/stock-extras.ts";

it("keeps the current option on stale saves and removes all links on deletion", async () => {
  const rows = await observeRecordExtras();
  expect(rows.map(({ kind }) => kind).toSorted()).toEqual([
    "stock_item",
    "stock_location",
  ]);
  const empty = { images: [], notes: [], options: [] };
  for (const row of rows) {
    expect(row.staleOutcome).toBe("stale");
    expect(row.chosen).toEqual([row.optionId]);
    expect(row.before).toEqual({
      images: [row.imageId],
      notes: [row.noteId],
      options: [row.optionId],
    });
    expect(row.after).toEqual(empty);
    expect(row.laterImage).toBe("notFound");
    expect(row.laterNote).toBeNull();
    expect(row.afterRetry).toEqual(empty);
  }
});
