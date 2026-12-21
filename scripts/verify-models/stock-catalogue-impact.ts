import { assertMatch, equal } from "@std/assert";
import { mapParallel, once, sumOf } from "#fp";
import {
  corruptOneFact,
  type TlaFact,
  tlaRecordModuleFor,
} from "#scripts/verify-models/data.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type CatalogueEdit,
  type ImpactOrder,
  type ImpactRefusal,
  reviewImpact,
} from "#shared/stock/catalogue-impact.ts";

/* jscpd:ignore-start -- static data, not code */
const fields = {
  afterUnits: "Int",
  beforeUnits: "Int",
  confirmation: "Str",
  orderCount: "Int",
  outcome: "Str",
  previewCurrent: "Bool",
  retryAccepted: "Bool",
  sameEdit: "Bool",
  sameOrders: "Bool",
  sample: "Str",
} as const;
const kit: CatalogueEdit = {
  childId: 2,
  parentId: 1,
  quantityRequired: 2,
  table: "stock_item_accessories",
};
/* jscpd:ignore-end */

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
const reviewed = {
  confirmation: "review",
  edit: kit,
  orders: [first, second],
} as const;

type Request = {
  confirmation: "missing" | "unrelated" | "review";
  edit: CatalogueEdit;
  orders: readonly ImpactOrder[];
};

const requests = {
  changedAssignment: { ...reviewed, orders: [order(7, 1, 1, 1), second] },
  changedNeed: { ...reviewed, orders: [order(7, 1, 0), second] },
  cleared: { ...reviewed, orders: [] },
  empty: { ...reviewed, confirmation: "missing", orders: [] },
  exact: reviewed,
  missing: { ...reviewed, confirmation: "missing" },
  moreUnits: { ...reviewed, orders: [first, order(8, 3)] },
  otherBooking: { ...reviewed, orders: [first, order(9, 2)] },
  otherKit: { ...reviewed, edit: { ...kit, parentId: 3 } },
  quantity: { ...reviewed, orders: [first, { ...second, quantity: 1 }] },
  redistributed: { ...reviewed, orders: [order(7, 2), order(8, 1)] },
  unrelated: { ...reviewed, confirmation: "unrelated" },
} satisfies Record<string, Request>;

type Observation = Request & {
  sample: string;
  decision: ImpactRefusal | null;
};

/** The same real confirmation goes to each changed request. */
const observations = once(async () => {
  const preview = requireValue(
    await reviewImpact(kit, reviewed.orders),
    "The first request must return a preview.",
  );
  const codes = {
    missing: undefined,
    review: preview.confirmImpact,
    unrelated: "0".repeat(64),
  };
  return mapParallel(async ([sample, request]: [string, Request]) => ({
    ...request,
    decision: await reviewImpact(
      request.edit,
      request.orders,
      codes[request.confirmation],
    ),
    sample,
  }))(Object.entries(requests));
});

/** Compare the input records themselves, not the codes that production makes. */
const factFor = async ({
  confirmation,
  decision,
  edit,
  orders,
  sample,
}: Observation): Promise<TlaFact<typeof fields>> => {
  const changes = orders.flatMap((row) => row.changes);
  const fact = {
    afterUnits: sumOf(
      (change: ImpactOrder["changes"][number]) => change.afterRequired,
    )(changes),
    beforeUnits: sumOf(
      (change: ImpactOrder["changes"][number]) => change.beforeRequired,
    )(changes),
    confirmation,
    orderCount: orders.length,
    sameEdit: equal(edit, reviewed.edit),
    sameOrders: equal(orders, reviewed.orders),
    sample,
  };
  if (decision === null) {
    return {
      ...fact,
      outcome: "allowed",
      previewCurrent: false,
      retryAccepted: false,
    };
  }
  assertMatch(decision.confirmImpact, /^[0-9a-f]{64}$/);
  const retry = await reviewImpact(edit, orders, decision.confirmImpact);
  return {
    ...fact,
    outcome: "refused",
    previewCurrent: equal(decision.affectedOrders, orders),
    retryAccepted: retry === null,
  };
};

const render = tlaRecordModuleFor("StockCatalogueImpactData", [
  "CommandFacts",
  fields,
]);

/** Substitute a real response before the producer inspects its rows and retries. */
const substitute =
  (sample: keyof typeof requests, source: keyof typeof requests) =>
  async () => {
    const rows = await observations();
    const { decision } = requireValue(
      rows.find((row) => row.sample === source),
      `No response for ${source}.`,
    );
    const changed = corruptOneFact(
      rows,
      (row) => row.sample === sample,
      `No review for ${sample}.`,
      (row) => ({ ...row, decision }),
    );
    return render(await mapParallel(factFor)(changed));
  };

export const catalogueImpactData = async () =>
  render(await mapParallel(factFor)(await observations()));

const allowUnreviewed = (sample: keyof typeof requests) =>
  substitute(sample, "exact");
export const unreviewedData = allowUnreviewed("missing");
export const otherBookingData = allowUnreviewed("otherBooking");
export const otherKitData = allowUnreviewed("otherKit");
export const refusedReviewData = substitute("exact", "missing");
export const oldPreviewData = substitute("redistributed", "missing");
