import {
  addCustomerByHand,
  expectCustomerOnListing,
} from "#test/specs/support/add-customer.ts";
import type { TicketsWorld } from "#test/specs/support/world.ts";
import { Then, When } from "#test-utils/cucumber.ts";

When(
  "the organiser adds {string} as a customer for the {word}",
  function (
    this: TicketsWorld,
    customer: string,
    listingName: string,
  ): Promise<void> {
    return addCustomerByHand(this, customer, listingName);
  },
);

Then(
  "the {word} attendee list shows {string}",
  function (
    this: TicketsWorld,
    listingName: string,
    customer: string,
  ): Promise<void> {
    return expectCustomerOnListing(this, listingName, customer);
  },
);
