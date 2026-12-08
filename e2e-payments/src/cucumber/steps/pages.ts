/**
 * Owner-page navigation and page-fact gathering shared by the booking and
 * refund steps: this scenario's booking identity, its attendee pages, the
 * Money records, the refund form, and the provider refund observation. Each
 * helper takes the scenario's World, so the steps hand over one value and the
 * owner session, booker identity, and credentials can never drift apart.
 */

import { Then, When } from "@cucumber/cucumber";
import { type BrowserSession, fillAndSubmit } from "#e2e/browser.ts";
import { catalogWords } from "#e2e/catalog-words.ts";
import { config } from "#e2e/config.ts";
import { type LiveWorld, worldStep } from "#e2e/cucumber/support/world.ts";
import {
  deleteCheckoutBundles,
  type FaultableDatabase,
} from "#e2e/db-fault.ts";
import {
  assertBookedInAdmin,
  countOnRoster,
  openListing,
  requireNoRecognisedIncome,
  submitBooking,
} from "#e2e/flow.ts";

/** One tab path segment on `/admin/attendees/:id`. */
export type AttendeeTab = "" | "actions" | "edit" | "ledger";

/** Delete sealed checkout bundles and fail if none existed. */
export const requireDeletedCheckoutBundles = async (
  server: FaultableDatabase,
): Promise<void> => {
  if ((await deleteCheckoutBundles(server)) < 1) {
    throw new Error("expected at least 1 sealed checkout bundle to delete");
  }
};

import { pageTextCount, pageTextIncludes } from "#e2e/page-text.ts";
import type { SandboxRefundObservation } from "#e2e/providers/types.ts";
import type { RefundPageFacts } from "#e2e/refund-outcome.ts";
import { SCHEMA_ATLAS_MACHINES } from "#shared/schema-atlas/index.ts";

/** Fail loudly with what was counted when a number is not what the scenario
 * promised. */
export const requireExactly = (
  actual: number,
  expected: number,
  what: string,
): void => {
  if (actual !== expected) {
    throw new Error(`expected ${expected} ${what}, found ${actual}`);
  }
};

/** How many links with this exact visible text the page offers. */
export const exactLinkCount = async (
  session: BrowserSession,
  text: string,
): Promise<number> =>
  await session.page.getByRole("link", { exact: true, name: text }).count();

/** The page must not offer any link with this exact visible text. */
export const requireNoExactLink = async (
  session: BrowserSession,
  text: string,
  what: string,
): Promise<void> =>
  requireExactly(await exactLinkCount(session, text), 0, what);

/** Open this scenario's listing admin page and return its body text. */
export const openScenarioListing = (
  world: LiveWorld,
  tab: "overview" | "attendees",
): Promise<string> =>
  openListing(
    ownerOf(world),
    world.scenario.listingName,
    world.scenario.owner,
    tab,
  );

/** The listing's Attendees roster, opened fresh. */
export const openScenarioRoster = (world: LiveWorld): Promise<string> =>
  openScenarioListing(world, "attendees");

/** How many times the booker appears on the listing's Attendees tab. */
export const bookingsOnRoster = async (world: LiveWorld): Promise<number> =>
  countOnRoster(await openScenarioRoster(world), world.scenario.booker.email);

/** The roster must mention this text. */
export const requireOnScenarioRoster = async (
  world: LiveWorld,
  expected: string,
  missing: string,
): Promise<void> => {
  const roster = await openScenarioRoster(world);
  if (!roster.includes(expected)) throw new Error(missing);
};

/** Exactly one booking for this scenario's booker is on the roster. */
export const requireSingleBooking = async (
  world: LiveWorld,
  what: string,
): Promise<void> => requireExactly(await bookingsOnRoster(world), 1, what);

/** The listing page must show no recognised income (a free booking). */
export const requireNoPaymentIncome = async (
  world: LiveWorld,
): Promise<void> => {
  await openScenarioListing(world, "overview");
  await requireNoRecognisedIncome(ownerOf(world));
};

/** The visitor submits the booking form on the published listing. */
export const bookAsVisitor = (world: LiveWorld): Promise<void> =>
  submitBooking(
    world.resources.visitor,
    world.bookingPath,
    world.scenario.booker,
  );

/** The scenario's owner session. */
/* jscpd:ignore-start -- one-line world property accessor */
export const ownerOf = (world: LiveWorld): BrowserSession =>
  world.resources.owner;
/* jscpd:ignore-end */

/** Open this scenario's attendee (the booker's row) on its Overview tab. */
export const openAttendeePage = async (world: LiveWorld): Promise<void> => {
  await openAttendeePageIn(ownerOf(world), world);
};

/** The same navigation inside an independently signed-in owner window. */
export const openAttendeePageIn = async (
  session: BrowserSession,
  world: LiveWorld,
): Promise<void> => {
  const roster = await openListing(
    session,
    world.scenario.listingName,
    world.scenario.owner,
    "attendees",
  );
  if (!roster.includes(world.scenario.booker.email)) {
    await session.dumpPage("attendee-missing-from-roster");
    throw new Error(
      `${world.scenario.booker.email} is not on the ${world.scenario.listingName} roster`,
    );
  }
  await session.clickLink(world.scenario.booker.name);
};

/** The attendee's current URL (…/admin/attendees/<id>…). */
const attendeePathOf = (session: BrowserSession): string => {
  const match = session.page.url().match(/\/admin\/attendees\/(\d+)/);
  if (!match) {
    throw new Error(`not on an attendee page (at ${session.page.url()})`);
  }
  return `/admin/attendees/${match[1]}`;
};

/** The tab read inside any owner session (the second stale-form window needs
 * this against its own signed-in session). */
export const openAttendeeTabIn = async (
  session: BrowserSession,
  tab: AttendeeTab,
): Promise<string> => {
  await session.goto(
    `${attendeePathOf(session)}${tab === "" ? "" : `/${tab}`}`,
  );
  return await session.bodyText();
};

/** Read — never send — this checkout's refund state, recording the journal. */
export const observeRefund = async (
  world: LiveWorld,
): Promise<SandboxRefundObservation> => {
  const { provider, secrets } = world.paidProvider;
  const observation = await provider.observeRefund(world.paidCheckout, secrets);
  world.recordObservation(JSON.stringify(observation));
  return observation;
};

/** Register a `When` step that drives a hosted checkout with the hosted-payment timeout. */
export const hostedPaymentWhen = (
  text: string,
  run: (world: LiveWorld, word?: string) => Promise<void>,
): void => {
  When(
    text,
    { timeout: config.hostedPaymentStepTimeoutMs },
    text.includes("{word}")
      ? async function (this: LiveWorld, word: string): Promise<void> {
          await run(this, word);
        }
      : worldStep(run),
  );
};

/** Require every string in `expected` to appear in `body`, dumping the page on miss. */
export const requireAllTexts = async (
  session: BrowserSession,
  body: string,
  expected: readonly string[],
  artifact: string,
  what: string,
): Promise<void> => {
  const missing = expected.filter((value) => !body.includes(value));
  if (missing.length === 0) return;
  await session.dumpPage(artifact);
  throw new Error(
    `${what} missing (${missing.join(", ")}):\n${body.slice(0, 800)}`,
  );
};

/** Assert a provider refund observation satisfies `ok`, naming what was expected. */
const refundObservationCheck =
  (ok: (observation: SandboxRefundObservation) => boolean, expected: string) =>
  async (world: LiveWorld, context: string): Promise<void> => {
    const observation = await observeRefund(world);
    if (!ok(observation)) {
      throw new Error(
        `${context}: expected ${expected}, observed: ${JSON.stringify(observation)}`,
      );
    }
  };

/** The provider must show no refund for this checkout (pending / 0 returned). */
export const requireZeroReturned = refundObservationCheck(
  (obs) => obs.kind === "pending",
  "no refund on provider",
);

/** The provider must show exactly the captured amount returned — nothing
 * more, never reported as a different or partial sum. */
export const requireFullAmountReturned = refundObservationCheck(
  (obs) => obs.kind === "completed" && obs.returnedAmount === config.unitPrice,
  `the full captured amount (${config.unitPrice}) returned`,
);

/**
 * Gather the refund page facts for classification. The warning is read from
 * the page the submission landed on (its flash does not survive navigation),
 * then the attendee Overview supplies the refund status and Refresh control,
 * and the Actions tab supplies the offered actions.
 */
export const gatherRefundPageFacts = async (
  world: LiveWorld,
): Promise<RefundPageFacts> => {
  const landing = await ownerOf(world).bodyText();
  const unfinishedWorkWarningVisible =
    /do not send the refund again|could not be recorded in money/i.test(
      landing,
    );

  const { overview, paymentDetails } = await attendeeOverviewFacts(world);
  const refundedVisible =
    (await pageTextIncludes(
      paymentDetails,
      "attendees",
      "admin.attendees.refund_status",
    )) &&
    !(await pageTextIncludes(
      paymentDetails,
      "attendees",
      "admin.attendees.not_refunded",
    )) &&
    (await pageTextIncludes(
      paymentDetails,
      "attendees",
      "admin.attendees.refunded",
    ));
  const refreshReachable = await pageTextIncludes(
    overview,
    "attendees",
    "admin.attendees.refresh_payment",
  );

  await openAttendeeTabIn(ownerOf(world), "actions");
  return {
    deleteActionVisible:
      (await exactLinkCount(
        ownerOf(world),
        await catalogWords("common", "common.delete"),
      )) > 0,
    refreshReachable,
    refundActionVisible:
      (await exactLinkCount(
        ownerOf(world),
        await catalogWords("attendees", "attendee_form.action_refund"),
      )) > 0,
    refundedVisible,
    unfinishedWorkWarningVisible,
  };
};

/** Open this scenario's attendee and return the given tab's text. */
export const attendeeTabOf = async (
  world: LiveWorld,
  tab: AttendeeTab,
): Promise<string> => {
  await openAttendeePage(world);
  return await openAttendeeTabIn(ownerOf(world), tab);
};

/** How many refund transfers the attendee's Money statement carries. */
export const moneyRefundCount = async (world: LiveWorld): Promise<number> =>
  await pageTextCount(
    await attendeeTabOf(world, "ledger"),
    "ledger",
    "admin.ledger.human.refund_cash",
  );

/** The attendee's Money statement must carry exactly this many refunds. */
export const requireMoneyRefunds = async (
  world: LiveWorld,
  expected: number,
  what: string,
): Promise<void> =>
  requireExactly(await moneyRefundCount(world), expected, what);

/** The attendee Overview's body text and its Payment Details block. */
export const attendeeOverviewFacts = async (
  world: LiveWorld,
): Promise<{ overview: string; paymentDetails: string }> => {
  const overview = await attendeeTabOf(world, "");
  const paymentDetails = await ownerOf(world)
    .page.locator("section.panel", {
      hasText: await catalogWords(
        "attendees",
        "admin.attendees.payment_details",
      ),
    })
    .first()
    .innerText();
  return { overview, paymentDetails };
};

const clickOwnerCatalogLink = async (
  world: LiveWorld,
  group: Parameters<typeof catalogWords>[0],
  key: string,
): Promise<void> => {
  await ownerOf(world).clickLink(await catalogWords(group, key));
};

/** Open the attendee's rendered refund confirmation form (not submitted). */
export const openRefundForm = async (world: LiveWorld): Promise<void> => {
  await attendeeTabOf(world, "actions");
  await clickOwnerCatalogLink(
    world,
    "attendees",
    "attendee_form.action_refund",
  );
};

/**
 * The system map's promises this scenario must leave true: every declared
 * machine renders, the live check finds no stored rule break, and no SumUp
 * money is waiting on the operator. This runs against the scenario's real
 * stored rows, so a refund mid-observation and a young SumUp staging row
 * must both read as clean — a flagged row here is a machine whose declared
 * rules and real writes disagree.
 */
export const requireSystemMapAnswersClean = async (
  world: LiveWorld,
): Promise<void> => {
  const session = ownerOf(world);
  await session.goto("/admin/schema");
  const body = await session.bodyText();
  const promises = [
    "All stored records fit the system rules.",
    "No SumUp checkout needs your attention.",
  ];
  const missing = promises.filter((line) => !body.includes(line));
  const machines = await session.page
    .locator("[data-schema-atlas-machine]")
    .count();
  if (missing.length === 0 && machines === SCHEMA_ATLAS_MACHINES.length) {
    return;
  }
  await session.dumpPage("system-map-not-clean");
  throw new Error(
    "the system map did not answer clean: " +
      `${machines}/${SCHEMA_ATLAS_MACHINES.length} machines rendered; ` +
      `missing: ${missing.join(" | ") || "none"}`,
  );
};

/** Assert the listing carries exactly one lost-order note and zero refunds. */
export const requireLostOrderNoteOnce = async (
  world: LiveWorld,
): Promise<void> => {
  requireExactly(
    await bookingsOnRoster(world),
    0,
    "attendee booking for lost sealed order",
  );
  await openScenarioListing(world, "overview");
  const missingReason = await catalogWords(
    "payment",
    "payment.lost_order.order_missing",
  );
  const noRefund = await catalogWords(
    "payment",
    "payment.lost_order.refund_none",
  );
  const checkout = world.paidCheckout;
  const reference =
    checkout.provider === "stripe"
      ? checkout.paymentIntentId
      : checkout.provider === "square"
        ? checkout.paymentId
        : checkout.transactionId;
  const providerLabel = checkout.provider === "stripe" ? "Stripe" : "Square";
  const systemNotes = ownerOf(world).page.locator(
    "section.attendee-notes .system-note-alert",
  );
  requireExactly(
    await systemNotes.count(),
    1,
    "lost-order system note on listing",
  );
  const noteText = await systemNotes.first().innerText();
  await requireAllTexts(
    ownerOf(world),
    noteText,
    [missingReason, noRefund, providerLabel, reference],
    "lost-order-note-missing-detail",
    "lost-order system note",
  );
  await requireZeroReturned(world, `${providerLabel} lost sealed order`);
};

/** Submit the currently-rendered refund confirmation form. */
export const submitRenderedRefundForm = async (
  session: BrowserSession,
  bookerName: string,
): Promise<void> =>
  fillAndSubmit(
    session,
    { confirmIdentifier: bookerName },
    await catalogWords("attendees", "admin.attendees.refund_submit"),
  );

Then(
  "the owner sees one attendee and the captured income once",
  async function (this: LiveWorld): Promise<void> {
    const attendees = await assertBookedInAdmin(
      this.resources.owner,
      this.bookingIdentity,
      this.scenario.owner,
    );
    requireExactly(
      countOnRoster(attendees, this.scenario.booker.email),
      1,
      `booking for ${this.scenario.booker.email} after the replay`,
    );
  },
);

Then(
  "the owner's system map answers clean",
  worldStep(requireSystemMapAnswersClean),
);

/** The owner edits the listing's price while the visitor is mid-checkout. */
const changeListingPrice = async (world: LiveWorld): Promise<void> => {
  await openScenarioListing(world, "overview");
  await clickOwnerCatalogLink(world, "entity-pages", "entity.tab.edit");
  await ownerOf(world).fillField(
    "unitPrice",
    ((config.unitPrice + 100) / 100).toFixed(2),
  );
  await ownerOf(world).clickButton(
    await catalogWords("common", "common.save_changes"),
  );
  world.recordPhase("listing-price-changed");
};

When(
  "the owner changes the listing price in another browser",
  worldStep(changeListingPrice),
);
