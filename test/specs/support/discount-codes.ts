/**
 * Promo codes, from the organiser making one to a customer's price coming
 * down. The organiser's half drives the real modifier form; the customer's
 * half fills in the real booking page and presses its own buttons, so a code
 * box that stopped rendering, or a quote button that stopped working, fails
 * the story rather than being worked around.
 */

import { stub } from "@std/testing/mock";
import { formatCurrency } from "#shared/currency.ts";
import { requireValue } from "#shared/required-value.ts";
import { stripePaymentProvider } from "#shared/stripe-provider.ts";
import {
  keepsWhatTheOrganiserSaw,
  requireGroup,
  withAdminPage,
} from "#test/specs/support/browser.ts";
import { fillInAndSend } from "#test/specs/support/form-controls.ts";
import { listingNamed } from "#test/specs/support/listings.ts";
import { minorUnits } from "#test/specs/support/money.ts";
import { openBookingPage } from "#test/specs/support/public-booking.ts";
import {
  type AsksAboutOneThing,
  keepsAnswerAs,
  requiredWorldValue,
  type StoryJourney,
  type TicketsWorld,
  whatTheyWereTold,
} from "#test/specs/support/world.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { completePaidCheckout } from "#test-utils/order-journey.ts";
import { enableFeature, setupStripe } from "#test-utils/settings.ts";
import type { TestBrowser } from "#test-utils/test-browser.ts";

/** The organiser makes a percentage-off promo code through the real form,
 * named after the code so the summary shows the words the story uses. */
export const organiserCreatesCode = async (
  world: TicketsWorld,
  code: string,
  percentOff: number,
): Promise<void> => {
  await enableFeature("modifiers");
  await withAdminPage(world, "/admin/modifiers/new", async (browser) => {
    await fillInAndSend(
      browser,
      {
        calcKind: "percent",
        calcValue: String(percentOff),
        code,
        direction: "discount",
        name: code,
        trigger: "code",
      },
      "Create Modifier",
    );
    keepsWhatTheOrganiserSaw(world, browser);
    // Creation lands back on the list; the new code's own link carries its id.
    const rows = browser.currentHtml.matchAll(
      /<a[^>]*href="\/admin\/modifiers\/(\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/g,
    );
    // Matched whole, so an older "SAVE100" can never stand in for "SAVE10".
    const id = requireGroup(
      [...rows].find((row) => row[2]!.replace(/<[^>]*>/g, "").trim() === code),
      `The modifier list offers no link to ${code}`,
    );
    world.things.remember("record", code, Number(id));
  });
};

/** Whether a listing's booking page asks for a promo code at all. */
export const codeBoxOffered: AsksAboutOneThing = async (world, listingName) => {
  const browser = await openBookingPage(listingNamed(world, listingName));
  return /\sname="promoCode"/.test(browser.currentHtml);
};

const CUSTOMER = { email: "quoter@example.com", name: "Quote Asker" };

/** Send the booking page's form with the customer's own details and the code
 * they typed, through whatever button the journey is pressing. */
const sendWithTheCode = (
  browser: TestBrowser,
  code: string,
  button: string,
): Promise<void> => {
  const payload = { ...CUSTOMER, promoCode: code };
  return fillInAndSend(browser, payload, button);
};

/** One customer journey from a listing's booking page: the payment provider
 * stands ready, the page is opened, and the rest is what the journey does
 * with the code the customer holds. */
const fromBookingPage =
  <Answer>(
    journey: (
      world: TicketsWorld,
      browser: TestBrowser,
      code: string,
    ) => Promise<Answer>,
  ) =>
  async (
    world: TicketsWorld,
    listingName: string,
    code: string,
  ): Promise<Answer> => {
    await setupStripe();
    return journey(
      world,
      await openBookingPage(listingNamed(world, listingName)),
      code,
    );
  };

/** Fill the booking page in with a code and press its own "Show total"
 * button. What comes back is the site's whole answer, kept as sent — a word
 * beside the table is as much a disclosure as a word inside it. */
const askForTotal = async (
  browser: TestBrowser,
  code: string,
): Promise<string> => {
  await sendWithTheCode(browser, code, "Show total");
  // A quote with no table is the site refusing to total the order, so the
  // story stops here rather than reading a refusal as a summary.
  requiredWorldValue(
    browser.currentHtml.match(/<table class="order-summary">/)?.[0],
    "the price summary",
  );
  return browser.currentHtml;
};

/** What every customer journey here is told: which listing, and the code the
 * customer typed into the box (empty when they typed none). */
type APlaceAndACode = [listingName: string, code: string];

/** What the site answers when a place's price is asked for with a code — or,
 * with the code left empty, without one. */
export const quoteFor: StoryJourney<APlaceAndACode, string> = fromBookingPage(
  (_world, browser, code) => askForTotal(browser, code),
);

/** The customer asks what a place costs with the code they hold, and keeps
 * the answer for the story to read. */
export const customerAsksPrice: StoryJourney<APlaceAndACode, void> =
  keepsAnswerAs("price summary", quoteFor);

/** The summary the customer was last shown. */
export const priceSummary = (world: TicketsWorld): string =>
  whatTheyWereTold(world, "price summary");

/** The one figure on the summary's total row. */
export const summaryTotal = (world: TicketsWorld): string =>
  requireValue(
    priceSummary(world).match(/order-summary-total[\s\S]*?<\/tr>/)?.[0],
    "The summary shows no total row",
  );

/** The customer books with a code and pays. The booking page's own form
 * builds the checkout, and the payment completes through the provider — so
 * the code the customer typed is the one the books record. */
export const customerPaysWithCode: StoryJourney<APlaceAndACode, void> =
  fromBookingPage(async (_world, browser, code) => {
    const captured: { intent: unknown } = { intent: null };
    const sessionId = "cs_discount_code";
    {
      using _checkoutStub = stub(
        stripePaymentProvider,
        "createCheckoutSession",
        (intent) => {
          captured.intent = intent;
          return Promise.resolve({
            checkoutUrl: "https://spec.test/checkout",
            sessionId,
          });
        },
      );
      await sendWithTheCode(browser, code, "Continue");
    }
    const intent = requireValue(
      captured.intent,
      "Pressing Continue never reached the payment provider",
    );
    await completePaidCheckout(
      intent as Parameters<typeof completePaidCheckout>[0],
      sessionId,
    );
  });

/** The exact money words the story's own numbers come to, e.g. "£9.00". */
export const asMoney = (pounds: string): string =>
  formatCurrency(minorUnits(pounds));

/** The summary line a discount writes: the code's name and what it took off. */
export const expectDiscountLine = (
  world: TicketsWorld,
  code: string,
  poundsOff: string,
): void => {
  const summary = priceSummary(world);
  expectIncludesAll(summary, [code, formatCurrency(-minorUnits(poundsOff))]);
};
