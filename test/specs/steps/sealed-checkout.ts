import { expect } from "@std/expect";
import { bookingIdsOnListing } from "#test/specs/support/attendee-pages.ts";
import { expectTicketAnswersOnPage } from "#test/specs/support/buyer-questions.ts";
import {
  configureCardShopWithListing,
  deliverStripeConfirmation,
  expectProviderHoldsOnlyToken,
  expectReturnPageConfirmed,
  openPaymentReturnPage,
  startPaidTicketCheckout,
} from "#test/specs/support/sealed-checkout.ts";
import { step } from "#test/specs/support/world.ts";
import { Given, Then, When } from "#test-utils/cucumber.ts";

Given(
  "the site takes card payments and sells a {word} for {word}",
  step(configureCardShopWithListing),
);

When(
  "a visitor starts paying for 2 places on the {word}, writing {string} and {string}",
  step(startPaidTicketCheckout),
);

Then(
  "the payment provider holds only the sealed-order token and no personal details",
  step(expectProviderHoldsOnlyToken),
);

Then(
  "no booking exists yet on the {word}",
  step(async (world, listingName: string) => {
    expect((await bookingIdsOnListing(world, listingName)).length).toBe(0);
  }),
);

When(
  "the payment provider confirms the payment( again)",
  step(deliverStripeConfirmation),
);

When("the visitor opens the payment return page", step(openPaymentReturnPage));

Then(
  "the {word} still holds {int} booking with {string} and {string}",
  step(
    async (
      world,
      listingName: string,
      count: number,
      first: string,
      second: string,
    ) => {
      expect((await bookingIdsOnListing(world, listingName)).length).toBe(
        count,
      );
      await expectTicketAnswersOnPage(world, listingName, [first, second]);
    },
  ),
);

Then(
  "the payment return page confirms the booking",
  step(expectReturnPageConfirmed),
);
