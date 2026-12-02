import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  existingState,
  linkRow,
  listingRow,
  onlyRow,
  optionsOf,
  rowOf,
  run,
  stateOf,
  usdRow,
} from "./import-support.ts";

describe("Etsy import plan", () => {
  test("plans linked, manual, and fuzzy rows", async () => {
    const linked = await run(
      existingState({ links: [linkRow("111", 9)] }),
      optionsOf({ plan: true }),
    );
    expect(onlyRow(linked.report)).toMatchObject({
      action: "would-update",
      listingId: 9,
    });

    const manual = await run(
      existingState(),
      optionsOf({ links: new Map([["111", 9]]), plan: true }),
    );
    expect(onlyRow(manual.report)).toMatchObject({
      action: "would-link",
      via: "manual",
    });

    const fuzzy = await run(
      existingState({ listings: [listingRow(9, "Organic Face Cream")] }),
      optionsOf({ plan: true }),
      [rowOf({ title: "Organic Face Cream Deluxe | Handmade" })],
    );
    expect(onlyRow(fuzzy.report)).toMatchObject({
      action: "would-link",
      score: expect.any(Number),
      via: "fuzzy",
    });

    const pending = await run(stateOf(), optionsOf({ plan: true }), [usdRow()]);
    expect(onlyRow(pending.report).price).toBe("pending");
  });

  test("uses the site currency, or refuses none", async () => {
    const site = (siteCurrency: string | null) =>
      existingState({ currency: siteCurrency, links: [linkRow("111", 9)] });
    const priceOf = async (
      siteCurrency: string | null,
      override: string | null,
      rowCurrency: string,
    ) => {
      const { report } = await run(
        site(siteCurrency),
        optionsOf({ currency: override, links: new Map(), plan: true }),
        [rowOf({ price: { amount: 12.5, currency: rowCurrency } })],
      );
      return onlyRow(report).price;
    };
    expect(await priceOf("EUR", null, "EUR")).toBe("updated");
    expect(await priceOf(null, "GBP", "GBP")).toBe("updated");
    const refused = await run(
      existingState({ currency: null }),
      optionsOf({ currency: null, plan: true }),
      [rowOf()],
    ).then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(refused)).toContain("did not name its currency");
  });
});
