/** The month rule's direct tests. The date parsing module's tests live in
 *  date-string.test.ts beside the parsing module. */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import * as v from "valibot";
import { IsoMonthSchema } from "#shared/validation/date.ts";

describe("IsoMonthSchema", () => {
  it("accepts every real month of a year", () => {
    expect(v.is(IsoMonthSchema, "2026-01")).toBe(true);
    expect(v.is(IsoMonthSchema, "2026-09")).toBe(true);
    expect(v.is(IsoMonthSchema, "2026-12")).toBe(true);
  });

  it("refuses a month outside 01 to 12", () => {
    expect(v.is(IsoMonthSchema, "2026-00")).toBe(false);
    expect(v.is(IsoMonthSchema, "2026-13")).toBe(false);
    expect(v.is(IsoMonthSchema, "2026-99")).toBe(false);
  });
});
