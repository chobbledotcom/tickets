import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  buildServicingFieldSchema,
  parseCostTarget,
  parseServicingForm,
} from "#routes/admin/servicing/form-model.ts";
import { FormParams } from "#shared/form-data.ts";

describe("service event form", () => {
  const listings = new Map([
    [1, "daily"],
    [2, "standard"],
  ] as const);
  const parse = (fields: Record<string, string>) =>
    parseServicingForm(new FormParams(fields), listings);

  it("offers only the job details, not customer or payment fields", () => {
    expect(buildServicingFieldSchema().map(({ name }) => name)).toEqual([
      "name",
      "startDate",
      "dayCount",
    ]);
  });

  it("requires a name but no contact details or bookings", () => {
    expect(() => parse({ name: "  " })).toThrow("Name is required");
    expect(parse({ name: "  Inspection  ", startDate: "" })).toEqual({
      bookings: [],
      date: null,
      name: "Inspection",
    });
  });

  it("saves the requested holds and ignores customer controls and obsolete zeroes", () => {
    expect(
      parse({
        address: "12 Main Street",
        dayCount: "2",
        email: "customer@example.com",
        lineListing1: "2",
        name: "Inspection",
        noqty0: "1",
        phone: "0123",
        qty1: "9",
        quantity1: "2",
        quantity2: "1",
        quantity3: "0",
        remainingBalance: "9000",
        specialInstructions: "Ring the bell",
        startDate: "2099-06-24",
        statusId: "3",
      }),
    ).toEqual({
      bookings: [
        { date: "2099-06-24", durationDays: 2, listingId: 1, quantity: 2 },
        { date: null, listingId: 2, quantity: 1 },
      ],
      date: "2099-06-24",
      name: "Inspection",
    });
  });

  it("keeps a saved duration when Days is absent but accepts an explicit blank as one day", () => {
    const saved = {
      bookings: [
        { date: "2099-07-01", durationDays: 4, listingId: 1, quantity: 1 },
      ],
      date: "2099-07-01",
      id: 1,
      name: "Job",
      ticketToken: "token",
    };
    const fields = { name: "Repairs", quantity1: "2", startDate: saved.date };
    const edit = (form: FormParams) =>
      parseServicingForm(form, listings, saved).bookings;
    const hold = { date: saved.date, listingId: 1, quantity: 2 };
    expect(edit(new FormParams(fields))).toEqual([
      { ...hold, durationDays: 4 },
    ]);
    expect(edit(new FormParams({ ...fields, dayCount: "" }))).toEqual([
      { ...hold, durationDays: 1 },
    ]);
  });

  for (const [fields, message] of [
    [{ quantity0: "1" }, "A listing no longer exists."],
    [{ quantity3: "1" }, "A listing no longer exists."],
    [
      { quantity1: "abc" },
      "Enter a whole number of 0 or more for each quantity.",
    ],
    [{ startDate: "2026-02-30" }, "Enter a valid start date."],
    [
      { quantity1: "1", startDate: "" },
      "Choose a start date for daily listings.",
    ],
    [{ dayCount: "1e1" }, "Enter a whole number from 1 to 90 for Days."],
  ] as const) {
    it(`refuses ${JSON.stringify(fields)}`, () => {
      expect(() => parse({ name: "Repairs", ...fields })).toThrow(message);
    });
  }

  it("accepts only a business cost or a positive listing number", () => {
    expect(parseCostTarget("business_cost")).toEqual({ kind: "business" });
    expect(parseCostTarget("42")).toEqual({ kind: "listing", listingId: 42 });
    for (const invalid of ["", "0", "abc"])
      expect(parseCostTarget(invalid)).toBeNull();
  });
});
