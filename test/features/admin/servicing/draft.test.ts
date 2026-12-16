import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  BUSINESS_COST,
  COST,
  isServiceCostAccountType,
  REVENUE,
  SERVICE_COST_ACCOUNT_TYPES,
} from "#accounting/accounts.ts";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import {
  costAmountAriaLabel,
  eventFormFieldValues,
  eventFormQuantities,
  formatCurrentHoldsSummary,
  savedCostDraft,
  savedEventDraft,
  servicingCostRowId,
} from "#routes/admin/servicing/draft.ts";
import { FormParams } from "#shared/form-data.ts";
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
            { listingId: 1, quantity: 2 },
            { listingId: 9, quantity: 1 },
          ],
        },
        new Map([[1, "Studio"]]),
      ),
    ).toBe("Studio (2), Deleted listing (1)");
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
});
