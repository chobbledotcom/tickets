import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { requireValue } from "#shared/required-value.ts";
import {
  type CatalogueEdit,
  type ImpactOrder,
  reviewImpact,
} from "#shared/stock/catalogue-impact.ts";

const kit: CatalogueEdit = {
  childId: 2,
  parentId: 1,
  quantityRequired: 2,
  table: "stock_item_accessories",
};

const order = (
  id: number,
  quantity: number,
  beforeRequired = quantity,
  assigned = 0,
): ImpactOrder => ({
  attendeeId: id,
  changes: [
    {
      afterAssigned: assigned,
      afterRequired: quantity * 2,
      beforeAssigned: assigned,
      beforeRequired,
      resourceId: 2,
      resourceKind: "item",
      resourceName: "Lamp",
    },
  ],
  date: "",
  endAt: null,
  listingAttendeeId: id + 10,
  listingId: 5,
  listingName: "Camp",
  quantity,
  startAt: null,
});

const first = order(7, 1);
const second = order(8, 2);
const reviewed = [first, second];

const expectPreview = async (
  edit: CatalogueEdit,
  orders: ImpactOrder[],
  confirmation?: string,
) => {
  const expected = structuredClone(orders);
  const preview = requireValue(
    await reviewImpact(edit, orders, confirmation),
    `Missing preview for ${JSON.stringify({ edit, orders })}`,
  );
  expect(preview.messageKey).toBe(
    confirmation === undefined
      ? "stock.impact.required"
      : "stock.impact.changed",
  );
  expect(preview.affectedOrders).toEqual(expected);
  expect(preview.confirmImpact).toMatch(/^[0-9a-f]{64}$/);
  expect(await reviewImpact(edit, orders, preview.confirmImpact)).toBeNull();
  return preview.confirmImpact;
};

it("needs no review for an empty change and accepts an exact review on retry", async () => {
  expect(await reviewImpact(kit, [])).toBeNull();
  const code = await expectPreview(kit, reviewed);
  expect(await reviewImpact(kit, [], code)).toBeNull();
  expect(await expectPreview(kit, reviewed, "0".repeat(64))).toBe(code);
});

it("binds a review to the exact edit and booking rows, even with equal totals", async () => {
  const code = await expectPreview(kit, reviewed);
  for (const edit of [
    { ...kit, parentId: 3 },
    { ...kit, childId: 3 },
    { ...kit, quantityRequired: 1 },
    { ...kit, table: "stock_item_listings" as const },
  ]) {
    await expectPreview(edit, reviewed, code);
  }
  for (const orders of [
    [order(7, 1, 0), second],
    [order(7, 1, 1, 1), second],
    [first, order(8, 3)],
    [first, order(9, 2)],
    [first, { ...second, attendeeId: 9 }],
    [first, { ...second, listingAttendeeId: 19 }],
    [first, { ...second, quantity: 1 }],
    [order(7, 2), order(8, 1)],
    [second, first],
    [first, first, second],
    [second],
  ]) {
    await expectPreview(kit, orders, code);
  }
});
