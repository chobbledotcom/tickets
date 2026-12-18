import { once, sumOf } from "#fp";
import { ensureMessageGroups } from "#i18n";
import {
  corruptOneFact,
  type TlaFact,
  tlaRecords,
} from "#scripts/verify-models/data.ts";
import {
  approvalScope,
  decidePlanApproval,
} from "#shared/stock/plan/approval.ts";
import type { ProposedPick } from "#shared/stock/plan/result.ts";
import { buildGroupReviewFacts } from "#shared/stock/plan/review.ts";
import type { PlanSnapshotInput } from "#shared/stock/plan/verify.ts";
import {
  JUNE_FRI,
  JUNE_SAT,
  stockDemandItem,
  stockKitLink,
  stockPlanBooking,
} from "#test-utils/stock-fixtures.ts";

/* jscpd:ignore-start -- static data, not code */
const fields = {
  accepted: "Bool",
  edit: "Str",
  firstPicks: "Int",
  firstUnits: "Int",
  outcome: "Str",
  picksPreserved: "Bool",
  reviewSecond: "Bool",
  secondPicks: "Int",
  secondUnits: "Int",
  targetSecond: "Bool",
} as const;
/* jscpd:ignore-end */

type ApprovalFact = TlaFact<typeof fields>;

/** Each order needs one speaker. A spare third speaker makes excess demand
 * observable even when every individual pick passes its capacity check. */
const input = {
  allocations: [],
  bookings: [stockPlanBooking(1, 1), stockPlanBooking(2, 1)],
  catalog: {
    itemLinks: [],
    items: [1, 2, 3].map((id) => stockDemandItem(id, { poolId: 1 })),
    kitLinks: [],
    poolLinks: [{ listingId: 1, poolId: 1, quantityRequired: 1 }],
  },
  today: JUNE_FRI.startDay,
};

const review = buildGroupReviewFacts(input);
const changedItem = (
  change: Partial<PlanSnapshotInput["catalog"]["items"][number]>,
) => ({
  ...input.catalog,
  items: input.catalog.items.map((item) =>
    item.id === 1 ? { ...item, ...change } : item,
  ),
});

const edits = {
  damage: { ...input, catalog: changedItem({ status: "damaged" }) },
  hold: {
    ...input,
    catalog: {
      ...input.catalog,
      holds: [
        {
          firstDay: input.today,
          lastDay: JUNE_SAT.startDay,
          quantity: 1,
          stockItemId: 1,
        },
      ],
    },
  },
  kit: {
    ...input,
    catalog: { ...input.catalog, kitLinks: [stockKitLink(1, 3)] },
  },
  midnight: { ...input, today: JUNE_SAT.startDay },
  none: input,
  note: { ...input, catalog: changedItem({ revision: 2 }) },
  sku: { ...input, catalog: changedItem({ sku: "NEW-SPEAKER" }) },
} satisfies Record<string, PlanSnapshotInput>;

const first = { listingAttendeeId: 1, quantity: 1, stockItemId: 1 };
const second = { listingAttendeeId: 2, quantity: 1, stockItemId: 2 };
const units = (id: number, picks: readonly ProposedPick[]) =>
  sumOf((p: ProposedPick) => (p.listingAttendeeId === id ? p.quantity : 0))(
    picks,
  );

const observe = (
  bookingIds: readonly number[],
  picks: readonly ProposedPick[],
  bookings = review.bookings,
  edit: keyof typeof edits = "none",
): ApprovalFact => {
  const result = decidePlanApproval(
    approvalScope({
      bookingIds,
      idempotencyKey: "speaker-plan",
      picks,
      review: { ...review, bookings },
    }),
    edits[edit],
  );
  const batch = result.ok ? result.value.sortedPicks : [];
  return {
    accepted: result.ok,
    edit,
    firstPicks: units(1, picks),
    firstUnits: units(1, batch),
    outcome: result.ok ? "accepted" : result.error.code,
    picksPreserved:
      result.ok &&
      picks.every((pick) =>
        batch.some(
          (saved) =>
            saved.listingAttendeeId === pick.listingAttendeeId &&
            saved.stockItemId === pick.stockItemId &&
            saved.quantity === pick.quantity,
        ),
      ),
    reviewSecond: bookings.some((b) => b.listingAttendeeId === 2),
    secondPicks: units(2, picks),
    secondUnits: units(2, batch),
    targetSecond: bookingIds.includes(2),
  };
};

const observations = once(async () => {
  await ensureMessageGroups(["common", "stock"]);
  return [
    observe([2, 1], [second, first]),
    observe([1], [first]),
    observe([1], [first], review.bookings.slice(0, 1)),
    observe([1, 2], [first]),
    observe([1, 2], [first, second, { ...first, stockItemId: 3 }]),
    ...(["note", "midnight", "hold", "damage", "kit", "sku"] as const).map(
      (edit) => observe([1, 2], [first, second], review.bookings, edit),
    ),
  ];
});

export type ApprovalFault =
  | "partial"
  | "surplus"
  | "wrongRefusal"
  | "acceptHeld"
  | "rejectNote";

const acceptFault = (fact: ApprovalFact): ApprovalFact => ({
  ...fact,
  accepted: true,
  firstUnits: fact.firstPicks,
  outcome: "accepted",
  picksPreserved: true,
  secondUnits: fact.secondPicks,
});

const APPROVAL_FAULTS: Readonly<
  Record<
    ApprovalFault,
    {
      readonly match: (fact: ApprovalFact) => boolean;
      readonly patch: (fact: ApprovalFact) => ApprovalFact;
    }
  >
> = {
  acceptHeld: {
    match: (fact) => fact.edit === "hold",
    patch: (fact) => ({ ...observe([1, 2], [first, second]), edit: fact.edit }),
  },
  partial: {
    match: (fact) => fact.reviewSecond && !fact.targetSecond,
    patch: acceptFault,
  },
  rejectNote: {
    match: (fact) => fact.edit === "note",
    patch: (fact) => ({
      ...fact,
      accepted: false,
      firstUnits: 0,
      outcome: "plan_changed",
      picksPreserved: false,
      secondUnits: 0,
    }),
  },
  surplus: {
    match: (fact) => fact.firstPicks > 1,
    patch: acceptFault,
  },
  wrongRefusal: {
    match: (fact) => !fact.reviewSecond,
    patch: (fact) => ({ ...fact, outcome: "invalid_plan" }),
  },
};

export const approvalTable = async (fault?: ApprovalFault) => {
  const facts = await observations();
  const rows =
    fault === undefined
      ? facts
      : corruptOneFact(
          facts,
          APPROVAL_FAULTS[fault].match,
          `Missing ${fault} approval`,
          APPROVAL_FAULTS[fault].patch,
        );
  return tlaRecords("ApprovalFacts", fields, rows);
};
