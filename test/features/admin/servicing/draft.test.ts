import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  BUSINESS_COST,
  COST,
  isServiceCostAccountType,
  REVENUE,
  SERVICE_COST_ACCOUNT_TYPES,
} from "#accounting/accounts.ts";
import {
  assertPositiveCostAmount,
  assertServiceCostInput,
  ListingNotHeldError,
  matchesStoredCostReplay,
  planServiceCostAdjustment,
  ServiceCostInputError,
  serviceCostRevisionParts,
  servicingStateRevision,
} from "#db/attendees/servicing-rules.ts";
import {
  costAmountAriaLabel,
  costEditFeedback,
  costRefusalMessage,
  eventFormFieldValues,
  eventFormQuantities,
  formatCostConfirmation,
  formatCurrentHoldsSummary,
  hasServicingRevisionConflict,
  savedCostDraft,
  savedEventDraft,
  servicingCostRowId,
} from "#routes/admin/servicing/draft.ts";
import { FormParams } from "#shared/form-data.ts";
import {
  formatHoldPreview,
  HOLD_PREVIEW_ATTR,
  type HoldPreviewCopy,
  holdPreviewDataset,
  holdPreviewDateSpan,
} from "#shared/servicing-hold-preview.ts";
import { testListingWithCount } from "#test-utils/factories.ts";

describe("servicing draft restoration and account schema", () => {
  it("declares service-cost account types from one shared collection", () => {
    expect(SERVICE_COST_ACCOUNT_TYPES).toEqual([COST, BUSINESS_COST]);
    expect(isServiceCostAccountType(COST)).toBe(true);
    expect(isServiceCostAccountType(BUSINESS_COST)).toBe(true);
    expect(isServiceCostAccountType(REVENUE)).toBe(false);
  });

  it("isolates event drafts from cost drafts and ignores unrelated forms", () => {
    expect(savedEventDraft(null)).toBeNull();
    expect(savedCostDraft(null)).toBeNull();

    const unrelated = new FormParams({ other: "1" });
    expect(savedEventDraft(unrelated)).toBeNull();
    expect(savedCostDraft(unrelated)).toBeNull();

    const costForm = new FormParams({
      amount: "50.00",
      memo: "Insurance",
      servicingFormKind: "cost",
      targetListingId: "business_cost",
    });
    expect(savedEventDraft(costForm)).toBeNull();
    expect(savedCostDraft(costForm)).toEqual({
      amount: "50.00",
      memo: "Insurance",
      targetListingId: "business_cost",
    });

    for (const fields of [
      { amount: "25", costRevision: "7" },
      { amount: "25", servicingFormKind: "correction" },
    ]) {
      const correction = new FormParams(fields);
      expect(savedCostDraft(correction)).toBeNull();
      expect(savedEventDraft(correction)).toBeNull();
    }

    const implicitCost = new FormParams({ amount: "12.00", memo: "Raw" });
    expect(savedEventDraft(implicitCost)).toBeNull();
    expect(savedCostDraft(implicitCost)).toEqual({
      amount: "12.00",
      memo: "Raw",
      targetListingId: "",
    });

    const implicitEvent = new FormParams({
      dayCount: "3",
      name: "Boiler",
      quantity0: "1",
      quantity7: "2",
      startDate: "",
    });
    expect(savedCostDraft(implicitEvent)).toBeNull();
    expect(savedEventDraft(implicitEvent)).toEqual({
      dayCount: "3",
      name: "Boiler",
      quantities: new Map([[7, "2"]]),
      startDate: "",
    });

    const partialEvent = new FormParams({
      quantity4: "0",
      servicingFormKind: "event",
    });
    expect(savedEventDraft(partialEvent)).toEqual({
      dayCount: null,
      name: null,
      quantities: new Map([[4, "0"]]),
      startDate: null,
    });
  });

  it("preserves explicit drafted zeroes while keeping absent listings at their stored quantities", () => {
    const listings = [
      testListingWithCount({ id: 1, name: "Studio" }),
      testListingWithCount({ id: 2, name: "Hall" }),
    ];
    const event = {
      bookings: [
        { listingId: 1, quantity: 2 },
        { listingId: 2, quantity: 3 },
      ],
      date: "2099-08-01",
      id: 5,
      name: "Maintenance",
      ticketToken: "tok",
    };
    const draft = savedEventDraft(
      new FormParams({
        dayCount: "91",
        name: "Renamed",
        quantity1: "0",
        servicingFormKind: "event",
        startDate: "",
      }),
    );

    expect(
      eventFormFieldValues(
        null,
        { quantities: new Map(), startDate: "2099-01-01" },
        null,
      ),
    ).toEqual({
      dayCount: 1,
      name: "",
      startDate: "2099-01-01",
    });
    expect(
      eventFormFieldValues(
        event,
        { quantities: new Map(), startDate: "" },
        savedEventDraft(
          new FormParams({ dayCount: "", servicingFormKind: "event" }),
        ),
      ),
    ).toEqual({
      dayCount: "",
      name: "Maintenance",
      startDate: "2099-08-01",
    });
    expect(
      eventFormFieldValues(
        event,
        { quantities: new Map(), startDate: "" },
        draft,
      ),
    ).toEqual({
      dayCount: "91",
      name: "Renamed",
      startDate: "",
    });
    expect(eventFormQuantities(listings, event, new Map(), draft)).toEqual(
      new Map([
        [1, "0"],
        [2, "3"],
      ]),
    );
    expect(
      eventFormQuantities(listings, null, new Map([[2, 4]]), null),
    ).toEqual(
      new Map([
        [1, "0"],
        [2, "4"],
      ]),
    );
  });

  it("formats current holds summaries, row ids, and row amount labels", () => {
    expect(servicingCostRowId(42)).toBe("cost-42");
    expect(formatCurrentHoldsSummary({ bookings: [] }, new Map())).toBe(
      "No places held",
    );
    expect(
      formatCurrentHoldsSummary(
        {
          bookings: [
            { date: "2099-07-01", listingId: 1, quantity: 2 },
            { date: "2099-07-10", durationDays: 3, listingId: 2, quantity: 1 },
            { listingId: 9, quantity: 1 },
          ],
        },
        new Map([
          [1, "Studio"],
          [2, "Barn"],
        ]),
      ),
    ).toBe(
      "Studio (2) on Wednesday 1 July 2099 (1 day), " +
        "Barn (1) on 10–12 July 2099 (3 days), " +
        "Deleted listing (1)",
    );
    expect(costAmountAriaLabel("Main hall", "")).toBe("Amount for Main hall");
    expect(costAmountAriaLabel("Main hall", "Boiler part")).toBe(
      "Amount for Main hall (Boiler part)",
    );
    expect(
      servicingStateRevision({
        bookings: [{ listingId: 1 }],
        date: null,
        name: "Check",
      }),
    ).toBe('["Check","",["1::1:1"]]');
  });

  it("plans service cost adjustments, receipts, refusals, and revision conflicts purely", () => {
    expect(
      planServiceCostAdjustment({ amount: 5000, revision: 1 }, 5000, 99),
    ).toEqual({ kind: "saved" });
    expect(
      planServiceCostAdjustment({ amount: 0, revision: 2 }, 3000, 2),
    ).toEqual({ kind: "reversed" });
    expect(
      planServiceCostAdjustment({ amount: 5000, revision: 2 }, 3000, 1),
    ).toEqual({ amount: 5000, kind: "stale" });
    expect(
      planServiceCostAdjustment({ amount: 5000, revision: 2 }, 3000, 2),
    ).toEqual({ delta: -2000, kind: "post", revision: 2 });
    expect(serviceCostRevisionParts(7, 2, 3000)).toEqual([
      "service_cost_revision",
      7,
      2,
      3000,
    ]);

    expect(() => assertPositiveCostAmount(0)).toThrow(ServiceCostInputError);
    expect(() =>
      assertServiceCostInput({ amount: 100, memo: "bad\x00note" }),
    ).toThrow(ServiceCostInputError);
    expect(
      matchesStoredCostReplay(
        {
          amount: 100,
          listingId: null,
          memo: "ok",
          occurredAt: null,
          servicingId: 1,
          transferId: 5,
        },
        { amount: 100, listingId: null, memo: "ok", servicingId: 1 },
      ),
    ).toBe(false);

    expect(
      formatCostConfirmation(
        {
          amount: 2500,
          id: 1,
          kind: "recorded",
          occurredAt: "2099-07-01T00:00:00Z",
        },
        "Studio",
        "UTC",
      ),
    ).toBe("Recorded £25 against Studio for Wednesday 1 July 2099.");
    expect(
      formatCostConfirmation(
        {
          amount: 1850,
          id: 1,
          kind: "replayed",
          occurredAt: "2099-07-01T00:00:00Z",
        },
        "Studio",
        "UTC",
      ),
    ).toBe(
      "Already recorded against Studio for Wednesday 1 July 2099. Current amount: £18.50.",
    );
    expect(
      formatCostConfirmation(
        {
          amount: 0,
          id: 1,
          kind: "replayed",
          occurredAt: "2099-07-01T00:00:00Z",
        },
        "Studio",
        "UTC",
      ),
    ).toBe(
      "Already recorded against Studio for Wednesday 1 July 2099. This cost was reversed.",
    );

    expect(costRefusalMessage(new ListingNotHeldError("raw"))).toBe(
      "This service event does not hold that listing.",
    );
    expect(costRefusalMessage(new ServiceCostInputError("bad input"))).toBe(
      "bad input",
    );
    expect(costEditFeedback({ kind: "not_found" }, "ok")).toBeNull();
    expect(costEditFeedback({ kind: "reversed" }, "ok")).toEqual({
      message: "This cost was reversed. Record a new cost instead.",
      succeeded: false,
    });
    expect(costEditFeedback({ amount: 4000, kind: "stale" }, "ok")).toEqual({
      message: "The cost is now £40. Review it before you save again.",
      succeeded: false,
    });
    expect(costEditFeedback({ kind: "saved" }, "Saved.")).toEqual({
      message: "Saved.",
      succeeded: true,
    });

    const staleForm = new FormParams({
      name: "Job",
      servicingFormKind: "event",
      servicingRevision: "old",
    });
    const draft = savedEventDraft(staleForm);
    expect(hasServicingRevisionConflict(staleForm, draft, "new")).toBe(true);
    expect(hasServicingRevisionConflict(staleForm, draft, "old")).toBe(false);
    expect(hasServicingRevisionConflict(null, null, "old")).toBe(false);
  });

  it("builds hold-preview datasets and enforces the pure 90-day bound without DOM validity", () => {
    const copy: HoldPreviewCopy = {
      daily: "Places per day",
      days: "Days",
      effect: "Blocked.",
      empty: "None.",
      "invalid-date": "Bad date.",
      "invalid-days": "Bad days.",
      "invalid-quantity": "Bad qty.",
      "missing-date": "Need date.",
      standard: "Standard",
    };
    expect(holdPreviewDataset(copy)).toEqual({
      "data-daily": "Places per day",
      "data-days": "Days",
      "data-effect": "Blocked.",
      "data-empty": "None.",
      [HOLD_PREVIEW_ATTR]: true,
      "data-invalid-date": "Bad date.",
      "data-invalid-days": "Bad days.",
      "data-invalid-quantity": "Bad qty.",
      "data-missing-date": "Need date.",
      "data-standard": "Standard",
    });
    expect(holdPreviewDateSpan("2028-02-28", 1)).toBe("28 February 2028");
    expect(holdPreviewDateSpan("2028-02-28", 3)).toBe(
      "28 February 2028 – 1 March 2028",
    );
    expect(
      formatHoldPreview(
        {
          daysValid: true,
          daysValue: "91",
          fields: [{ daily: true, name: "Studio", rawQuantity: "2" }],
          startDate: "2028-01-01",
        },
        (key) => copy[key],
      ),
    ).toBe("Places per day: Studio (2). Bad days.");
  });
});
