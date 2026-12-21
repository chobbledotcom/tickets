import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { describeCommandEvidence } from "./stock-command-evidence.ts";

/* jscpd:ignore-start -- static data, not code */
const allowed = {
  outcome: "allowed",
  previewCurrent: false,
  retryAccepted: false,
};
const refused = {
  outcome: "refused",
  previewCurrent: true,
  retryAccepted: true,
};
const controls = [
  [{ sample: "missing" }, allowed],
  [{ sample: "otherBooking" }, allowed],
  [{ sample: "otherKit" }, allowed],
  [{ sample: "exact" }, refused],
  [
    { sample: "redistributed" },
    { previewCurrent: false, retryAccepted: false },
  ],
] as const;

const wanted = [
  "missing",
  "unrelated",
  "exact",
  "otherKit",
  "changedNeed",
  "changedAssignment",
  "otherBooking",
  "redistributed",
  "quantity",
  "moreUnits",
  "empty",
  "cleared",
];
/* jscpd:ignore-end */

describeCommandEvidence(
  "stock catalogue impact",
  "StockCatalogueImpact",
  {
    caseOf: (fact) => String(fact.sample),
    controls,
    outcomes: { allowed: 3, refused: 9 },
    wanted,
  },
  (clean) => {
    it("allows only an exact review or no affected bookings", () => {
      const reviewed = {
        afterUnits: 6,
        beforeUnits: 3,
        confirmation: "review",
        orderCount: 2,
        sameEdit: true,
        sameOrders: true,
      };
      const changed = { ...reviewed, ...refused, sameOrders: false };
      const empty = {
        ...reviewed,
        ...allowed,
        afterUnits: 0,
        beforeUnits: 0,
        orderCount: 0,
        sameOrders: false,
      };
      expect(clean()).toEqual(
        expect.arrayContaining([
          ...["missing", "unrelated"].map((confirmation) => ({
            ...reviewed,
            ...refused,
            confirmation,
            sample: confirmation,
          })),
          { ...reviewed, ...allowed, sample: "exact" },
          { ...reviewed, ...refused, sameEdit: false, sample: "otherKit" },
          { ...changed, beforeUnits: 2, sample: "changedNeed" },
          { ...changed, sample: "changedAssignment" },
          { ...changed, sample: "otherBooking" },
          { ...changed, sample: "redistributed" },
          { ...changed, sample: "quantity" },
          { ...changed, afterUnits: 8, beforeUnits: 4, sample: "moreUnits" },
          { ...empty, confirmation: "missing", sample: "empty" },
          { ...empty, sample: "cleared" },
        ]),
      );
    });
  },
);
