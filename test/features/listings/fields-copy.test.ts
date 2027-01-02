import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  type ListingCopy,
  listingCopy,
} from "#features/listings/fields-copy.ts";
import {
  type ListingCopyContext,
  listingCopyContext,
} from "#shared/listings/templates.ts";

const wordsOf = (copy: ListingCopy): string[] => [
  copy.capacity,
  copy.document,
  copy.page,
  copy.people,
  copy.person,
  copy.pricingHeading,
  copy.unit,
  copy.unitTitle,
  copy.units,
];

describe("the listing copy", () => {
  it("maps each template id to its vocabulary", () => {
    expect(
      [
        undefined,
        null,
        "unknown",
        "toString",
        "constructor",
        "__proto__",
        "custom",
        "physical-product",
        "online-digital",
        "hireable-item",
        "donation",
        "subscription",
        "one-off-event",
        "weekly-event",
        "day-pass",
      ].map(listingCopyContext),
    ).toEqual([
      "item",
      "item",
      "item",
      "item",
      "item",
      "item",
      "item",
      "item",
      "item",
      "hire",
      "donation",
      "subscription",
      "ticket",
      "ticket",
      "ticket",
    ]);
  });

  it("names each vocabulary's words", () => {
    const contexts = [
      "ticket",
      "item",
      "hire",
      "donation",
      "subscription",
    ] as const satisfies readonly ListingCopyContext[];
    expect(
      contexts.map((context) => wordsOf(listingCopy(context)).join("|")),
    ).toEqual([
      "customers|ticket|ticket page|customers|customer|Tickets & Pricing|ticket|Ticket|tickets",
      "items|order confirmation|listing page|buyers|buyer|Items & Pricing|item|Item|items",
      "items|order confirmation|listing page|customers|customer|Items & Pricing|item|Item|items",
      "donations|receipt|listing page|donors|donor|Donations & Pricing|donation|Donation|donations",
      "subscriptions|receipt|listing page|subscribers|subscriber|Subscriptions & Pricing|subscription|Subscription|subscriptions",
    ]);
  });
});
