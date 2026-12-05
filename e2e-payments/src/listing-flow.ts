import {
  type BrowserSession,
  clickControlOn,
  fillAndSubmit,
  hrefOf,
  requirePageText,
} from "./browser.ts";
import { catalogWords } from "./catalog-words.ts";
import { config } from "./config.ts";
import { log, step } from "./log.ts";

/** The fields one published listing is created with. */
export type ListingFields = {
  name: string;
  priceMinor: number;
  /** Sell as a Stripe subscription charging this amount every interval. */
  recurring?: {
    interval: "week" | "month" | "year";
    priceMinor: number;
  };
  /** Publish as the hidden, purchase-only renewal tier priced per month —
   * the listing a site-plan install needs so an assigned site can renew. */
  renewalTierMonths?: number;
  sitePlanMonths?: number;
};

/** Enable one toggleable admin feature (e.g. `subscriptions`, `questions`). */
export const enableAdminFeature = async (
  session: BrowserSession,
  slug: string,
): Promise<void> => {
  step(`Enabling admin feature "${slug}"`);
  await session.goto(`/admin/features/${slug}`);
  await session.check("enabled", "true");
  await session.submitLocator(
    session.page.locator('form:has(input[name="enabled"]) button').first(),
  );
};

/** Read the numeric id of a listing from the current `/admin/listing/:id` URL. */
export const listingIdFromUrl = (session: BrowserSession): number => {
  const match = session.page.url().match(/\/admin\/listing\/(\d+)/);
  if (!match) {
    throw new Error(
      `expected to be on /admin/listing/<id>, at ${session.page.url()}`,
    );
  }
  return Number(match[1]);
};

/** Create one free-text custom question at the given answer level, assign it to
 * all listings, and return its numeric id. */
export const createFreeTextQuestion = async (
  session: BrowserSession,
  text: string,
  answerLevel: "booking" | "listing" | "quantity",
): Promise<number> => {
  step(`Creating ${answerLevel}-level free-text question "${text}"`);
  await session.goto("/admin/questions");
  await session.typeInto("#new-question .md-editor .ProseMirror", text);
  await session.select("displayType", "free_text");
  await session.select("answerLevel", answerLevel);
  await session.clickButton(
    await catalogWords("questions", "questions.add_submit"),
  );
  await session.clickLink(text);
  const match = session.page.url().match(/\/admin\/questions\/(\d+)/);
  if (!match) {
    throw new Error(
      `expected to be on /admin/questions/<id>, at ${session.page.url()}`,
    );
  }
  await session.check("assignAll");
  await session.clickButton(
    await catalogWords("questions", "questions.save_listings"),
  );
  return Number(match[1]);
};

/** Fill and submit the admin listing form for one new listing, whatever its
 * kind — plain, subscription, site plan, or hidden renewal tier. */
export const submitListingForm = async (
  session: BrowserSession,
  {
    priceMinor,
    name,
    recurring,
    renewalTierMonths,
    sitePlanMonths,
  }: ListingFields,
): Promise<void> => {
  step(
    `Creating listing "${name}" (price=${priceMinor} minor units` +
      (recurring !== undefined
        ? `, ${recurring.priceMinor} every ${recurring.interval}`
        : "") +
      (sitePlanMonths !== undefined
        ? `, ${sitePlanMonths} months per unit`
        : "") +
      (renewalTierMonths !== undefined ? ", renewal tier" : "") +
      ")",
  );
  const template = recurring !== undefined ? "subscription" : "custom";
  await session.goto(`/admin/listing/new?template=${template}`);
  await session.fill("name", name);
  // The description is a rich markdown editor whose backing textarea is
  // hidden — type into the visible editing surface like a person.
  await session.typeInto(
    ".md-editor .ProseMirror",
    "End-to-end payment test listing",
  );
  await session.fill("maxAttendees", "100");
  await session.fill("maxQuantity", "5");
  await session.check("fields", "email");
  // The price field is entered in major units (e.g. "1.00"), not minor.
  await session.fill("unitPrice", (priceMinor / 100).toFixed(2));
  if (recurring !== undefined) {
    // single-assignment-ignore: Playwright form fill is not array mutation
    await session.fill(
      "recurringPrice",
      (recurring.priceMinor / 100).toFixed(2),
    );
    await session.select("recurringInterval", recurring.interval);
  }
  if (sitePlanMonths !== undefined || renewalTierMonths !== undefined) {
    // The builder-only fields sit in the collapsed Advanced settings section,
    // so open it the way an owner does before filling them.
    await clickControlOn(
      session.page,
      session.page.locator("details.listing-advanced > summary"),
    );
  }
  if (sitePlanMonths !== undefined) {
    await session.check("assignBuiltSite", "1");
    await session.fill("initialSiteMonths", String(sitePlanMonths));
  }
  if (renewalTierMonths !== undefined) {
    await session.check("hidden", "1");
    await session.check("purchaseOnly", "1");
    await session.fill("monthsPerUnit", String(renewalTierMonths));
  }
  await session.clickButton(
    await catalogWords("listings-table", "listings_table.create_listing"),
  );
};

/**
 * Create a visible listing through the real admin form and return its public
 * `/ticket/<slug>` booking path. `sitePlanMonths` additionally sells the
 * listing as a built-site plan buying that many months per unit (the app
 * only offers those fields while the builder is enabled, which the harness's
 * app server is).
 */
export const createListing = async (
  session: BrowserSession,
  fields: ListingFields,
): Promise<string> => {
  await submitListingForm(session, fields);

  // Open the new listing and read its public booking link.
  await session.goto("/admin/");
  await session.clickLink(fields.name);
  const href = await hrefOf(
    session.page.locator('a[href*="/ticket/"]').first(),
    "no public /ticket/ link found on the listing page",
  );
  const path = href.startsWith("http") ? new URL(href).pathname : href;
  log(`  public booking path: ${path}`);
  return path;
};

/** The three free-text questions and answers a sealed-questions scenario carries. */
export interface SealedQuestionSet {
  answers: {
    booking: string;
    listing: string;
    ticket0: string;
    ticket1: string;
  };
  bookingQuestionId: number;
  listingQuestionId: number;
  quantityQuestionId: number;
}

/** Create booking, listing, and per-ticket free-text questions and assign all
 * three to every listing. */
export const createSealedQuestionSet = async (
  owner: BrowserSession,
  runId: string,
): Promise<SealedQuestionSet> => {
  await enableAdminFeature(owner, "questions");
  const bookingQuestionId = await createFreeTextQuestion(
    owner,
    `E2E Booking Note ${runId}`,
    "booking",
  );
  const listingQuestionId = await createFreeTextQuestion(
    owner,
    `E2E Listing Note ${runId}`,
    "listing",
  );
  const quantityQuestionId = await createFreeTextQuestion(
    owner,
    `E2E Ticket Guest ${runId}`,
    "quantity",
  );
  return {
    answers: {
      // Deliberately long so the sealed order outgrows provider metadata caps
      // and clearly shrinks when resealed into a PII-stripped receipt.
      booking: `Booking-${runId} ${"sealed-answer-".repeat(20)}end`,
      listing: `Listing-${runId} vegetarian table`,
      ticket0: `GuestOne-${runId} front row`,
      ticket1: `GuestTwo-${runId} aisle seat`,
    },
    bookingQuestionId,
    listingQuestionId,
    quantityQuestionId,
  };
};

/** Assert whether the hidden-answers warning appears on the attendee Overview
 * and the `/admin/attendees` summary banner. */
export const verifyHiddenWarningState = async (
  owner: BrowserSession,
  overview: string,
  hiddenAnswer: string,
  expectedVisible: boolean,
): Promise<void> => {
  const warning = await catalogWords(
    "attendees",
    "attendee_warnings.hidden_answers",
    { count: 1 },
  );
  const deleteLink = await catalogWords(
    "attendees",
    "attendee_warnings.delete_hidden_answers",
  );
  if (expectedVisible) {
    if (
      !overview.includes(warning) ||
      !overview.includes(hiddenAnswer) ||
      !overview.includes(deleteLink)
    ) {
      await owner.dumpPage("attendee-missing-hidden-warning");
      throw new Error(
        `attendee page missing hidden-answers warning ("${warning}") or delete link`,
      );
    }
  } else if (overview.includes(warning) || overview.includes(hiddenAnswer)) {
    await owner.dumpPage("attendee-hidden-warning-still-present");
    throw new Error(
      "hidden-answers warning or deleted ticket answer still appears on attendee page",
    );
  }
  await owner.goto("/admin/attendees");
  if (expectedVisible) {
    const summary = owner.page
      .locator("details.attendee-notes-summary > summary")
      .first();
    if ((await summary.count()) === 0) {
      await owner.dumpPage("attendees-list-missing-hidden-warning");
      throw new Error(
        `attendees list missing hidden-answers summary ("${warning}")`,
      );
    }
    await clickControlOn(owner.page, summary);
    if (!(await owner.bodyText()).includes(warning)) {
      await owner.dumpPage("attendees-list-missing-hidden-warning");
      throw new Error(
        `attendees list missing hidden-answers warning ("${warning}")`,
      );
    }
  } else if (
    ((await owner.page.locator("body").textContent()) ?? "").includes(warning)
  ) {
    await owner.dumpPage("attendees-list-hidden-warning-still-present");
    throw new Error("hidden-answers warning still appears on /admin/attendees");
  }
};

/** Confirm deletion of hidden answers on `/admin/attendees/:id/delete-hidden-answers`. */
export const confirmDeleteHiddenAnswers = async (
  owner: BrowserSession,
  bookerName: string,
): Promise<void> => {
  await owner.clickLink(
    await catalogWords("attendees", "attendee_warnings.delete_hidden_answers"),
  );
  await fillAndSubmit(
    owner,
    { confirmIdentifier: bookerName },
    await catalogWords("attendees", "attendee_warnings.delete_submit"),
  );
};

/** Lower the first booking line's quantity on the attendee Edit tab and save. */
export const lowerFirstLineQuantity = async (
  owner: BrowserSession,
  quantity: string,
): Promise<void> => {
  const input = owner.page.locator("input.line-qty").first();
  // single-assignment-ignore: Playwright locator fill is not array mutation
  await input.fill(quantity, { timeout: config.actionTimeoutMs });
  await owner.clickButton(await catalogWords("common", "common.save_changes"));
};

/** Assert the cancel page heading and whether the retry link points at the listing. */
export const verifyCancelPage = async (
  visitor: BrowserSession,
  expectedRetryPath: string | null,
): Promise<void> => {
  await requirePageText(
    visitor,
    await catalogWords("payment", "payment.cancel.heading"),
    expectedRetryPath === null
      ? "cancel-page-no-bundle-missing-heading"
      : "cancel-page-missing-heading",
    "Expected payment cancelled heading; got:",
  );
  const tryAgain = await catalogWords("payment", "payment.cancel.try_again");
  const tryAgainLink = visitor.page.getByRole("link", {
    exact: true,
    name: tryAgain,
  });
  if (expectedRetryPath === null) {
    if ((await tryAgainLink.count()) !== 0) {
      throw new Error("cancel page still renders a dead Try again link");
    }
    const returnHome = await catalogWords(
      "payment",
      "payment.cancel.return_home",
    );
    const homeCount = await visitor.page
      .getByRole("link", { exact: true, name: returnHome })
      .count();
    if (homeCount !== 1) {
      throw new Error(
        `expected 1 Return home link on cancel page, found ${homeCount}`,
      );
    }
    return;
  }
  const retryHref = await hrefOf(
    tryAgainLink.first(),
    "cancel page missing Try again link while sealed bundle exists",
  );
  if (!retryHref.endsWith(expectedRetryPath)) {
    throw new Error(
      `expected retry link to end with "${expectedRetryPath}", got "${retryHref}"`,
    );
  }
};
