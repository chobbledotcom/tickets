/**
 * The Given steps: provider configuration, listing publication, and the
 * visitor's journey start. Setup, sign-in, provider configuration and listing
 * creation live in these visible steps — never in hooks.
 */

import { Given, Then, When } from "@cucumber/cucumber";
import { requirePageText } from "#e2e/browser.ts";
import { catalogWords } from "#e2e/catalog-words.ts";
import { config } from "#e2e/config.ts";
import {
  callbackTargetOf,
  payHosted,
  payStripeWithHeldReturn,
} from "#e2e/cucumber/steps/booking.ts";
import { webhookEvidenceThen } from "#e2e/cucumber/steps/webhook-evidence.ts";
import {
  type LiveWorld,
  registerWorldSteps,
  worldStep,
} from "#e2e/cucumber/support/world.ts";
import {
  assertSealedReceiptResealed,
  type SealedOrderCarrier,
  snapshotSealedOrder,
  squareLinkEndsPendingCount,
} from "#e2e/db-fault.ts";
import {
  assertFreeThankYou,
  submitBooking,
  waitForAppReturn,
  waitForHostedCheckout,
} from "#e2e/flow.ts";
import {
  confirmDeleteHiddenAnswers,
  createListing,
  createSealedQuestionSet,
  enableAdminFeature,
  type ListingFields,
  listingIdFromUrl,
  lowerFirstLineQuantity,
  submitListingForm,
  verifyHiddenWarningState,
} from "#e2e/listing-flow.ts";
import { buildOrderCatalog, type OrderCatalog } from "#e2e/order-flow.ts";
import { lastLoggedMatch, refuseOtherProvider } from "#e2e/providers/shared.ts";
import { deliverGenuineCallbackTwice } from "#e2e/providers/sumup-callback.ts";
import type { ProviderName } from "#e2e/providers/types.ts";
import type { LiveTarget } from "#e2e/targets.ts";
import { pollUntil } from "#e2e/util.ts";
import {
  attendeeTabOf,
  bookAsVisitor,
  hostedPaymentWhen,
  ownerOf,
  requireAllTexts,
  requireDeletedCheckoutBundles,
  requireExactly,
  requireLostOrderNoteOnce,
  requireNoPaymentIncome,
  requireSingleBooking,
} from "./pages.ts";

/* jscpd:ignore-start -- one-line target mismatch error template */
const refuseAnotherTarget = refuseOtherProvider<LiveTarget>(
  (wanted, running) =>
    `this scenario needs ${wanted}, but the harness is running the ${running} target`,
);
/* jscpd:ignore-end */

/** Set the target's provider up through the admin settings page. */
const configureCurrentProvider = async (world: LiveWorld): Promise<void> => {
  await world.prepareOwner();
  const { provider, secrets } = world.paidProvider;
  await provider.configure(world.resources.owner, secrets);
  world.recordPhase("provider-configured");
};

/** Ensure the owner is signed in and enable one admin feature. */
export const enableFeatureForOwner = async (
  world: LiveWorld,
  slug: string,
): Promise<void> => {
  await world.prepareOwner();
  await enableAdminFeature(ownerOf(world), slug);
};

/** Publish this scenario's listing through the real admin form: create it,
 * remember its public booking path, and record the given phase. The hidden
 * renewal tier has no public booking path to remember. */
export const publishListing = async (
  world: LiveWorld,
  phase: string,
  fields: ListingFields,
): Promise<void> => {
  await world.prepareOwner();
  if (fields.renewalTierMonths === undefined) {
    const path = await createListing(world.resources.owner, fields);
    world.record({
      listingId: listingIdFromUrl(world.resources.owner),
      listingPath: path,
    });
  } else {
    await submitListingForm(world.resources.owner, fields);
  }
  world.recordPhase(phase);
};

/** Publish the scenario's single listing at the given price. */
const publishPricedListing = async (
  world: LiveWorld,
  priceMinor: number,
): Promise<void> =>
  publishListing(world, "listing-published", {
    name: world.scenario.listingName,
    priceMinor,
  });

Given(
  /^(Stripe|Square|SumUp|<provider>) is configured with dedicated (?:test|sandbox) credentials$/,
  async function (this: LiveWorld, name: string): Promise<void> {
    refuseAnotherTarget(name.toLowerCase() as ProviderName, this.target);
    await configureCurrentProvider(this);
  },
);

/** The listing-publication Givens: each step text and the price it sets. */
const PUBLISHED_LISTING_STEPS: readonly [string, number][] = [
  ["the owner has published a free listing", 0],
  ["the owner has published a priced listing", config.unitPrice],
];

registerWorldSteps(Given, PUBLISHED_LISTING_STEPS, publishPricedListing);

/** A site-plan checkout is refused until a hidden purchase-only tier prices
 * the assigned site's renewals, so the plan's store needs this listing
 * before the visitor can buy the plan. */
const publishRenewalTierListing = async (world: LiveWorld): Promise<void> => {
  await publishListing(world, "tier-listing-published", {
    name: `E2E Renewal Tier ${world.scenario.runId}`,
    priceMinor: config.unitPrice,
    renewalTierMonths: 1,
  });
};

Given(
  "the owner has published a monthly renewal tier",
  worldStep(publishRenewalTierListing),
);

Given(
  "the owner has published a three-month site plan",
  async function (this: LiveWorld): Promise<void> {
    await publishListing(this, "plan-listing-published", {
      name: this.scenario.listingName,
      priceMinor: config.unitPrice,
      sitePlanMonths: 3,
    });
    // The plan sells three units on this scenario, so the expected income is
    // the three-unit total.
    this.record({ bookingPriceMinor: config.unitPrice * 3 });
  },
);

Given(
  "a separate visitor has begun paying for a priced listing",
  async function (this: LiveWorld): Promise<void> {
    refuseAnotherTarget("stripe", this.target);
    await configureCurrentProvider(this);
    await publishPricedListing(this, config.unitPrice);
    // The visitor submits the booking and is now parked on Stripe Checkout,
    // mid-payment — the price change happens while this checkout is open.
    await bookAsVisitor(this);
    await waitForHostedCheckout(this.resources.visitor);
    this.recordPhase("visitor-mid-checkout");
  },
);

Given(
  "the owner has published a package, its members and a plain listing",
  async function (this: LiveWorld): Promise<void> {
    await this.prepareOwner();
    // A paid catalog needs the provider configured before anything is booked,
    // or the whole order prices as a provider-less free reservation.
    const paid = this.target !== "free";
    if (paid) await configureCurrentProvider(this);
    const { runId } = this.scenario;
    const catalog: OrderCatalog = {
      kit: `E2E Kit ${runId}`,
      memberA: `E2E Tent ${runId}`,
      memberB: `E2E Stove ${runId}`,
      plain: `E2E Hamper ${runId}`,
    };
    const built = await buildOrderCatalog(
      this.resources.owner,
      {
        booker: this.scenario.booker,
        catalog,
        owner: this.scenario.owner,
      },
      { paid },
    );
    this.rememberBuiltOrder(built, catalog);
    this.recordPhase("order-catalog-published");
  },
);

When("a separate visitor books the listing", worldStep(bookAsVisitor));

Then(
  "the visitor sees the booking confirmation",
  async function (this: LiveWorld): Promise<void> {
    await assertFreeThankYou(this.resources.visitor);
  },
);

Then(
  "the owner sees one attendee and no payment income",
  async function (this: LiveWorld): Promise<void> {
    await requireSingleBooking(
      this,
      `booking for ${this.scenario.booker.email}`,
    );
    // A free booking recognises no money.
    await requireNoPaymentIncome(this);
  },
);

/** Which sealed-order table this target writes to. */
/* jscpd:ignore-start -- one-line target carrier ternary */
const sealedCarrierOf = (target: LiveTarget): SealedOrderCarrier =>
  target === "sumup" ? "sumup_checkouts" : "checkout_bundles";
/* jscpd:ignore-end */

Given(
  "the owner has published a priced listing with booking, listing and per-ticket questions",
  worldStep(async (world) => {
    await publishPricedListing(world, config.unitPrice);
    const questionSet = await createSealedQuestionSet(
      ownerOf(world),
      world.scenario.runId,
    );
    world.record({ bookingPriceMinor: config.unitPrice * 2, questionSet });
    world.recordPhase("sealed-questions-published");
  }),
);

/** Submit a two-ticket checkout with custom answers and settle it on `providerName`. */
const completeSealedQuestionsCheckout = async (
  world: LiveWorld,
  providerName: string,
): Promise<void> => {
  const wanted = providerName.toLowerCase() as ProviderName;
  refuseAnotherTarget(wanted, world.target);
  const q = world.extra("questionSet");
  const lid = world.extra("listingId");
  const formAnswers: Record<string, string> = {
    [`question${q.bookingQuestionId}`]: q.answers.booking,
    [`question${q.listingQuestionId}_line${lid}_0_0_ticket0`]:
      q.answers.listing,
    [`question${q.quantityQuestionId}_line${lid}_0_0_ticket0`]:
      q.answers.ticket0,
    [`question${q.quantityQuestionId}_line${lid}_0_0_ticket1`]:
      q.answers.ticket1,
  };
  const visitor = world.resources.visitor;
  await submitBooking(
    visitor,
    world.bookingPath,
    world.scenario.booker,
    "2",
    formAnswers,
  );
  await waitForHostedCheckout(visitor);
  world.record({
    sealedSnapshot: await snapshotSealedOrder(
      world.resources.server,
      sealedCarrierOf(world.target),
    ),
  });
  if (wanted === "stripe") {
    await payStripeWithHeldReturn(world);
    await requireSingleBooking(world, "booking created by Stripe webhook");
    await webhookEvidenceThen("booked")(world);
    await visitor.goto(world.heldReturn);
  } else if (wanted === "sumup") {
    await payHosted(world);
    await deliverGenuineCallbackTwice(callbackTargetOf(world));
    await visitor.goto(world.paidCheckout.returnUrl);
  } else {
    await payHosted(world);
    await visitor.goto(world.paidCheckout.returnUrl);
  }
  await waitForAppReturn(
    visitor,
    /reserved|success|thank/i,
    "sealed-questions-return-replay",
  );
  world.recordPhase("sealed-questions-checkout-settled");
};

hostedPaymentWhen(
  "a separate visitor completes the two-ticket checkout with custom answers using {word}",
  (world, providerName) =>
    completeSealedQuestionsCheckout(world, providerName ?? ""),
);

Then(
  "the sealed checkout row was resealed into a receipt without buyer PII",
  worldStep(async (world) => {
    const before = world.extra("sealedSnapshot");
    const after = await snapshotSealedOrder(
      world.resources.server,
      before.carrier,
    );
    const { answers } = world.extra("questionSet");
    assertSealedReceiptResealed(before, after, [
      world.scenario.booker.email,
      world.scenario.booker.name,
      answers.booking,
      answers.listing,
      answers.ticket0,
      answers.ticket1,
    ]);
    if (world.target === "square") {
      if (after.sessionIndex === null) {
        throw new Error(
          "Square checkout_bundles row was not linked to session_index",
        );
      }
      requireExactly(
        await squareLinkEndsPendingCount(world.resources.server),
        0,
        "pending square_link_ends row after Square payment",
      );
    }
    world.recordPhase("sealed-receipt-verified");
  }),
);

Then(
  "the attendee page shows the booking, listing and per-ticket answers",
  worldStep(async (world) => {
    const overview = await attendeeTabOf(world, "");
    const { answers } = world.extra("questionSet");
    await requireAllTexts(
      ownerOf(world),
      overview,
      [answers.booking, answers.listing, answers.ticket0, answers.ticket1],
      "attendee-missing-custom-answers",
      "attendee page stored answers",
    );
    world.recordPhase("custom-answers-verified");
  }),
);

When(
  "the owner lowers the attendee's quantity to one",
  worldStep(async (world) => {
    await attendeeTabOf(world, "edit");
    await lowerFirstLineQuantity(ownerOf(world), "1");
    world.recordPhase("attendee-quantity-lowered");
  }),
);

const HIDDEN_WARNING_STEPS: readonly [string, boolean, string][] = [
  [
    "the hidden answers warning appears on the attendee and attendees list",
    true,
    "hidden-answers-warning-verified",
  ],
  [
    "the hidden answers warning is gone",
    false,
    "hidden-answers-warning-cleared",
  ],
];

for (const [text, expectedVisible, phase] of HIDDEN_WARNING_STEPS) {
  Then(
    text,
    worldStep(async (world) => {
      await verifyHiddenWarningState(
        ownerOf(world),
        await attendeeTabOf(world, ""),
        world.extra("questionSet").answers.ticket1,
        expectedVisible,
      );
      world.recordPhase(phase);
    }),
  );
}

When(
  "the owner deletes the hidden answers",
  worldStep(async (world) => {
    await attendeeTabOf(world, "");
    await confirmDeleteHiddenAnswers(
      ownerOf(world),
      world.scenario.booker.name,
    );
    world.recordPhase("hidden-answers-deleted");
  }),
);

When(
  "a separate visitor begins checkout and the sealed order is lost before payment",
  worldStep(async (world) => {
    await bookAsVisitor(world);
    await waitForHostedCheckout(world.resources.visitor);
    await requireDeletedCheckoutBundles(world.resources.server);
    world.recordPhase("sealed-order-deleted-before-payment");
  }),
);

hostedPaymentWhen(
  "the visitor completes the paid checkout after the sealed order is lost",
  async (world) => {
    if (world.target === "stripe") {
      await payStripeWithHeldReturn(world);
      const logged = await pollUntil(config.paymentConfirmTimeoutMs, () =>
        Promise.resolve(
          lastLoggedMatch(
            world.resources.server.logPath,
            "E_PAYMENT_SESSION",
            0,
          ),
        ),
      );
      if (logged === null) {
        throw new Error(
          "Stripe webhook did not log E_PAYMENT_SESSION for the lost sealed order",
        );
      }
      await world.resources.visitor.goto(world.heldReturn);
    } else {
      await payHosted(world);
    }
    world.recordPhase("paid-after-sealed-order-lost");
  },
);

Then(
  "the visitor sees the payment verification failure",
  worldStep(async (world) => {
    await requirePageText(
      world.resources.visitor,
      await catalogWords("payment", "payment.error.verification_failed"),
      "lost-order-missing-verification-error",
      "Expected the visitor to see payment verification failure; got:",
    );
  }),
);

Then(
  "the listing carries one lost-order system note and no booking or refund was made",
  worldStep(async (world) => {
    await requireLostOrderNoteOnce(world);
    await requireNoPaymentIncome(world);
    if (
      lastLoggedMatch(
        world.resources.server.logPath,
        "E_PAYMENT_SESSION",
        0,
      ) === null
    ) {
      throw new Error("expected E_PAYMENT_SESSION to be logged for lost order");
    }
    world.recordPhase("lost-order-reported-once");
  }),
);

Then(
  "the listing still carries one lost-order system note and no refund",
  worldStep(async (world) => {
    await requireLostOrderNoteOnce(world);
    world.recordPhase("lost-order-deduplicated-on-replay");
  }),
);
