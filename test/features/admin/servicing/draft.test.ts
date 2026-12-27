import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  BUSINESS_COST,
  COST,
  isServiceCostAccountType,
  REVENUE,
  SERVICE_COST_ACCOUNT_TYPES,
  WORLD,
} from "#accounting/accounts.ts";
import {
  assertPositiveCostAmount,
  ListingNotHeldError,
  matchesStoredCostReplay,
  planServiceCost,
  planServiceCostAdjustment,
  ServiceCostInputError,
} from "#db/attendees/service-cost-rules.ts";
import { servicingStateRevision } from "#db/attendees/servicing-rules.ts";
import {
  costAmountAriaLabel,
  costEditFeedback,
  costRefusalMessage,
  draftKeepsDates,
  eventFormFieldValues,
  eventFormQuantities,
  formatCostConfirmation,
  formatCurrentHoldsSummary,
  restoreServicingDraft,
  servicingCostRowId,
} from "#features/admin/servicing/draft.ts";
import { parseBookingDays } from "#shared/booking-timing.ts";
import { FormParams } from "#shared/form-data.ts";
import {
  formatHoldPreview,
  HOLD_PREVIEW_ATTR,
  type HoldPreviewCopy,
  holdPreviewDataset,
  serviceDateProblem,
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
    const empty = { conflict: false, cost: null, event: null };
    expect(restoreServicingDraft(null, null)).toEqual(empty);
    const unrelated = new FormParams({ other: "1" });
    expect(restoreServicingDraft(unrelated, "old")).toEqual(empty);

    const costForm = new FormParams({
      amount: "50.00",
      memo: "Insurance",
      servicingFormKind: "cost",
      targetListingId: "business_cost",
    });
    expect(restoreServicingDraft(costForm, "old")).toEqual({
      ...empty,
      cost: {
        amount: "50.00",
        memo: "Insurance",
        targetListingId: "business_cost",
      },
    });

    for (const fields of [
      { amount: "25", costRevision: "7" },
      { amount: "25", servicingFormKind: "correction" },
    ]) {
      const correction = new FormParams(fields);
      expect(restoreServicingDraft(correction, "old")).toEqual(empty);
    }

    const implicitCost = new FormParams({ amount: "12.00", memo: "Raw" });
    expect(restoreServicingDraft(implicitCost, "old")).toEqual({
      ...empty,
      cost: { amount: "12.00", memo: "Raw", targetListingId: "" },
    });

    const implicitEvent = new FormParams({
      dayCount: "3",
      name: "Boiler",
      quantity0: "1",
      quantity7: "2",
      startDate: "",
    });
    expect(restoreServicingDraft(implicitEvent, null)).toEqual({
      ...empty,
      event: {
        dayCount: "3",
        name: "Boiler",
        quantities: new Map([[7, "2"]]),
        startDate: "",
      },
    });

    const partialEvent = new FormParams({
      quantity4: "0",
      servicingFormKind: "event",
    });
    expect(restoreServicingDraft(partialEvent, null).event).toEqual({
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
      listingTypes: new Map([
        [1, "standard"],
        [2, "standard"],
      ] as const),
      name: "Maintenance",
      ticketToken: "tok",
    };
    const undated = { dayCount: 1, startDate: "" };
    const draft = restoreServicingDraft(
      new FormParams({
        dayCount: "91",
        name: "Renamed",
        quantity1: "0",
        servicingFormKind: "event",
        startDate: "",
      }),
      null,
    ).event;

    expect(
      eventFormFieldValues(
        null,
        { quantities: new Map(), startDate: "2099-01-01" },
        null,
        undated,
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
        restoreServicingDraft(
          new FormParams({ dayCount: "", servicingFormKind: "event" }),
          null,
        ).event,
        undated,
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
        undated,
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
          [9, "Hall"],
        ]),
      ),
    ).toBe(
      "Studio (2) on Wednesday 1 July 2099 (1 day), " +
        "Barn (1) on 10–12 July 2099 (3 days), " +
        "Hall (1)",
    );
    expect(costAmountAriaLabel("Main hall", "")).toBe("Amount for Main hall");
    expect(costAmountAriaLabel("Main hall", "Boiler part")).toBe(
      "Amount for Main hall (Boiler part)",
    );
    expect(
      servicingStateRevision({
        bookings: [{ listingId: 1 }],
        date: null,
        listingTypes: new Map([[1, "standard"]]),
        name: "Check",
      }),
    ).toBe('["Check","",["1:standard::1:1"]]');
    const mixed = {
      dayCount: 2,
      hasMixedTimings: true,
      startDate: "2099-07-01",
    };
    expect(
      draftKeepsDates(mixed, { dayCount: 2, startDate: "2099-07-01" }),
    ).toBe(true);
    expect(
      draftKeepsDates(mixed, { dayCount: "3", startDate: "2099-07-01" }),
    ).toBe(false);
    expect(
      draftKeepsDates(mixed, { dayCount: "91", startDate: "2099-07-01" }),
    ).toBe(false);
    expect(parseBookingDays("   ")).toBe(1);
    expect(parseBookingDays(" 5 ")).toBe(5);
    expect(parseBookingDays("0")).toBeNull();
    expect(parseBookingDays("91")).toBeNull();
  });

  it("keeps corrections and reversals on the original cost account and date", () => {
    const account = { id: "8", type: BUSINESS_COST };
    const occurredAt = "2099-07-01T04:00:00.000Z";
    const current = {
      account,
      amount: 5000,
      costId: 7,
      occurredAt,
      revision: 2,
    };
    expect(planServiceCostAdjustment(current, 5000, 99)).toEqual({
      kind: "saved",
    });
    expect(
      planServiceCostAdjustment({ ...current, amount: 0 }, 3000, 2),
    ).toEqual({ kind: "reversed" });
    expect(planServiceCostAdjustment(current, 3000, 1)).toEqual({
      amount: 5000,
      kind: "stale",
    });
    for (const [target, amount, source, destination] of [
      [3000, 2000, WORLD, account],
      [5600, 600, account, WORLD],
      [0, 5000, WORLD, account],
    ] as const) {
      expect(planServiceCostAdjustment(current, target, 2)).toEqual({
        kind: "post",
        leg: { amount, destination, source },
        memo: "\x00svc_adj:7",
        occurredAt,
        parts: ["service_cost_revision", 7, 2, target],
      });
    }
  });

  it("rejects invalid amounts, internal note markers and orphaned replays", () => {
    expect(() => assertPositiveCostAmount(0)).toThrow(ServiceCostInputError);
    expect(() =>
      planServiceCost({
        amount: 100,
        listingId: null,
        memo: "bad\x00note",
        occurredAt: "2099-07-01T00:00:00Z",
        servicingId: 1,
      }),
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
  });

  it("formats replay and correction feedback in the supplied currency and time zone", () => {
    const site = { currency: "GBP", timezone: "UTC" };
    expect(
      formatCostConfirmation(
        {
          amount: 2500,
          id: 1,
          kind: "recorded",
          occurredAt: "2099-07-01T00:00:00Z",
        },
        "Studio",
        { currency: "JPY", timezone: "America/New_York" },
      ),
    ).toBe("Recorded ¥2,500 against Studio for Tuesday 30 June 2099.");
    expect(
      formatCostConfirmation(
        {
          amount: 1850,
          id: 1,
          kind: "replayed",
          occurredAt: "2099-07-01T00:00:00Z",
        },
        "Studio",
        site,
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
        site,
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
    expect(costEditFeedback({ kind: "not_found" }, "ok", "USD")).toBeNull();
    expect(costEditFeedback({ kind: "reversed" }, "ok", "USD")).toEqual({
      message: "This cost was reversed. Record a new cost instead.",
      succeeded: false,
    });
    expect(
      costEditFeedback({ amount: 4000, kind: "stale" }, "ok", "USD"),
    ).toEqual({
      message: "The cost is now $40. Review it before you save again.",
      succeeded: false,
    });
    expect(costEditFeedback({ kind: "saved" }, "Saved.", "USD")).toEqual({
      message: "Saved.",
      succeeded: true,
    });
  });

  it("only reports a conflict on an edit of a different revision", () => {
    const staleForm = new FormParams({
      name: "Job",
      servicingFormKind: "event",
      servicingRevision: "old",
    });
    expect(restoreServicingDraft(staleForm, "new").conflict).toBe(true);
    expect(restoreServicingDraft(staleForm, "old").conflict).toBe(false);
    expect(restoreServicingDraft(staleForm, null).conflict).toBe(false);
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
      start: "Start date",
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
      "data-start": "Start date",
    });
    expect(
      formatHoldPreview(
        {
          badDateInput: true,
          daysValid: true,
          daysValue: "1",
          fields: [],
          startDate: "",
        },
        copy,
      ),
    ).toBe("Bad date.");
    expect(
      formatHoldPreview(
        {
          daysValid: true,
          daysValue: "91",
          fields: [{ daily: true, name: "Studio", rawQuantity: "2" }],
          startDate: "2028-01-01",
        },
        copy,
      ),
    ).toBe("Places per day: Studio (2). Bad days.");
  });

  it("reports bad browser date input before checking the string value", () => {
    expect(serviceDateProblem("", false, true)).toBe("invalid-date");
    expect(serviceDateProblem("", true)).toBe("missing-date");
    expect(serviceDateProblem("", false)).toBeNull();
    expect(serviceDateProblem("2099-07-01", true)).toBeNull();
    expect(serviceDateProblem("2099-02-30", false)).toBe("invalid-date");
  });
});
