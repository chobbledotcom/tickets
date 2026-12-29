/**
 * Built site assignment — assigns pre-built sites to attendees after booking
 * completion, and sends the notification email with site URLs. Sites come
 * from the pool the operator stocks. Assignment never builds one. All of it
 * is gated behind CAN_BUILD_SITES.
 */

import { partition } from "@std/collections/partition";
import { settingsRead } from "#db/settings/read.ts";
import { runWithSiteBuildScope } from "#features/builder/dry-run.ts";
import { takePooledSiteForBuyer } from "#features/built-sites/claims.ts";
import { getAssignableBuiltSites } from "#features/built-sites/db.ts";
import type { BuiltSite } from "#features/built-sites/types.ts";
import {
  compact,
  groupToMap,
  mapNotNullish,
  mapSequential,
  sumOf,
  unique,
} from "#fp";
import { isBuilderEnabled } from "#shared/config.ts";
import {
  type EmailEntry,
  getActiveEmailConfig,
  sendEmail,
} from "#shared/email.ts";
import { pickTierListing } from "#shared/renewal-tier.ts";
import { siteBaseUrl } from "#shared/site-address.ts";
import {
  type MissedBuyer,
  reportOutOfStockBuyers,
  reportSiteAssignmentFailure,
  type SiteAssignmentConfigValidation,
} from "#shared/site-assignment-failure.ts";
import {
  completeUnfinishedRenewal,
  provisionSiteRenewal,
} from "#shared/site-renewal.ts";
import { parseEmail, type ValidEmail } from "#shared/validation/email.ts";

/** Info about an assigned site for email rendering */
type SiteAssignment = {
  siteUrl: string;
  listingName: string;
};

/** A listing selection being checked before payment/booking. */
type SiteAssignmentConfigEntry = {
  listing: {
    assignBuiltSite: boolean;
    id: number;
    initialSiteMonths: number;
    name: string;
  };
};

/** Validate selected site-assignment listings before taking payment/booking. */
export const validateSiteAssignmentConfig = async (
  entries: SiteAssignmentConfigEntry[],
): Promise<SiteAssignmentConfigValidation> => {
  const needsSite = entries.filter((e) => e.listing.assignBuiltSite);
  if (needsSite.length === 0) return { ok: true };

  if (!isBuilderEnabled()) {
    return {
      message:
        "Site assignment is not configured. Please contact the administrator.",
      ok: false,
      reason: "builder_disabled",
    };
  }

  const invalidInitialMonths = needsSite.find(
    (e) => e.listing.initialSiteMonths <= 0,
  );
  if (invalidInitialMonths) {
    return {
      listingId: invalidInitialMonths.listing.id,
      message:
        "Site assignment is not configured. Please contact the administrator.",
      ok: false,
      reason: "initial_months",
    };
  }

  if (!(await pickTierListing())) {
    return {
      message:
        "Site assignment is not configured. Please contact the administrator.",
      ok: false,
      reason: "missing_tier",
    };
  }

  return { ok: true };
};

/** Every buyer's outcome from one assignment run. */
type SiteAssignmentOutcome = {
  /** One entry per destination address. Each carries that buyer's sites. */
  emails: { assignments: SiteAssignment[]; to: ValidEmail }[];
  missedBuyers: MissedBuyer[];
};

type BuyerAssignmentOutcome =
  | { assignment: SiteAssignment; email: string; kind: "assigned" }
  | { buyer: MissedBuyer; kind: "missed" };

const assignedOutcome = (
  email: string,
  listingName: string,
  siteUrl: string,
): BuyerAssignmentOutcome => ({
  assignment: { listingName, siteUrl },
  email,
  kind: "assigned",
});

const assignSiteForBuyer = async (
  buyerPlans: EmailEntry[],
  available: BuiltSite[],
): Promise<BuyerAssignmentOutcome | null> => {
  // A no-quantity line books nothing. A refunded plan row bought nothing
  // that lasts.
  const booked = buyerPlans.filter(
    (e: EmailEntry) => e.attendee.quantity >= 1 && !e.attendee.refunded,
  );
  const [first] = booked;
  if (!first) return null;
  // The term is whatever the plan states today. A buyer whose plan was
  // edited after booking is corrected by hand from their payment record.
  const months = sumOf(
    (e: EmailEntry) => e.listing.initialSiteMonths * e.attendee.quantity,
  )(booked);

  // A claim can sit on a listing refunded later, and refunds do not unassign
  // sites. The served check spans every plan row, including refunded ones.
  // Months count only non-refunded rows.
  const servedListingIds = unique(buyerPlans.map((e) => e.listing.id));
  const listingName = unique(booked.map((e) => e.listing.name)).join(" + ");
  const take = await takePooledSiteForBuyer(
    available,
    first.attendee.id,
    servedListingIds,
    first.listing.id,
  );
  if (take.kind === "served") {
    // Keep the claim from an earlier run. Finish its renewal provisioning
    // and re-send its setup link in case the first email never arrived.
    await completeUnfinishedRenewal(take.site, months);
    return assignedOutcome(
      first.attendee.email,
      listingName,
      take.site.siteUrl,
    );
  }
  if (take.kind === "empty") {
    return {
      buyer: { attendee: first.attendee, listingName },
      kind: "missed",
    };
  }
  const site = take.site;
  await provisionSiteRenewal(
    site,
    months,
    `Failed to push initial renewal secrets for site ${site.id}`,
  );
  return assignedOutcome(first.attendee.email, listingName, site.siteUrl);
};

const assignSitesForEntries = async (
  entries: EmailEntry[],
): Promise<SiteAssignmentOutcome> => {
  const needsSite = entries.filter(
    (e: EmailEntry) => e.listing.assignBuiltSite,
  );
  if (needsSite.length === 0) return { emails: [], missedBuyers: [] };

  // Keep async assignment aligned with the pre-checkout validation gate.
  const config = await validateSiteAssignmentConfig(needsSite);
  if (!config.ok) {
    reportSiteAssignmentFailure(config, needsSite.length);
    return { emails: [], missedBuyers: [] };
  }

  // Reversed so pop() hands sites out in their original order without
  // reindexing the array on every take.
  const available = (await getAssignableBuiltSites()).toReversed();

  // One buyer's plan listings combine into one site: a 12-month listing plus
  // a 3-month listing buy one site with 15 months, never two sites.
  const plansByBuyer = Map.groupBy(needsSite, (e) => e.attendee.id);
  const outcomes = compact(
    await mapSequential((buyerPlans: EmailEntry[]) =>
      assignSiteForBuyer(buyerPlans, available),
    )([...plansByBuyer.values()]),
  );

  // One buyer's plans combine into one site and one email. Buyers sharing an
  // address share that email.
  const [assigned, missed] = partition(
    outcomes,
    (
      outcome,
    ): outcome is Extract<BuyerAssignmentOutcome, { kind: "assigned" }> =>
      outcome.kind === "assigned",
  );
  const missedBuyers = missed.map((outcome) => outcome.buyer);
  const sitesByEmail = groupToMap(
    (outcome: (typeof assigned)[number]) => outcome.email,
    (outcome) => outcome.assignment,
  )(assigned);

  const emails = mapNotNullish(
    ([email, assignments]: readonly [string, SiteAssignment[]]) => {
      const to = parseEmail(email);
      // An unparseable address has no destination. The site stays assigned and
      // only the email is skipped.
      return to ? { assignments, to } : null;
    },
  )(sitesByEmail);
  return { emails, missedBuyers };
};

const siteSetupUrl = (siteUrl: string): string =>
  `${siteBaseUrl(siteUrl)}/setup/`;

/** Send site assignment notification email */
const sendSiteAssignmentEmail = async (
  to: ValidEmail,
  assignments: SiteAssignment[],
): Promise<void> => {
  const config = getActiveEmailConfig();
  if (!config) return;

  const plural = assignments.length > 1;
  const subject = plural
    ? `Your ${assignments.length} new sites are ready`
    : "Your new site is ready";

  const greeting = `Your new site${plural ? "s are" : " is"} ready!`;
  const activationNote = plural
    ? "Visit the setup links below to activate your sites:"
    : "Visit the setup link below to activate your site:";

  const htmlList = assignments
    .map((a) => {
      const url = siteSetupUrl(a.siteUrl);
      return `<li>${a.listingName}: <a href="${url}">${url}</a></li>`;
    })
    .join("");

  const textList = assignments
    .map((a) => `- ${a.listingName}: ${siteSetupUrl(a.siteUrl)}`)
    .join("\n");

  const replyTo = parseEmail(settingsRead.businessEmail) ?? undefined;
  await sendEmail(config, {
    html: `<p>${greeting}</p><p>${activationNote}</p><ul>${htmlList}</ul>`,
    replyTo,
    subject,
    text: `${greeting}\n\n${activationNote}\n\n${textList}`,
    to,
  });
};

/** Assign pooled sites and send the notification email. Designed to be called
 * via addPendingWork. No-ops when CAN_BUILD_SITES is not enabled.
 *
 * The whole pipeline runs inside the site-build scope. SITE_BUILD_DRY_RUN
 * answers the claim, renewal-secret pushes, and emails as one unit. Live admin
 * actions on existing sites sit outside it. */
export const assignAndNotifyBuiltSites = async (
  entries: EmailEntry[],
): Promise<void> => {
  if (!isBuilderEnabled()) return;

  await runWithSiteBuildScope(async () => {
    const { emails, missedBuyers } = await assignSitesForEntries(entries);
    // The buyers' setup emails go first, so the operator warnings never spend
    // the request budget a setup email needs.
    await Promise.all(
      emails.map(({ assignments, to }) =>
        sendSiteAssignmentEmail(to, assignments),
      ),
    );
    await reportOutOfStockBuyers(missedBuyers);
  });
};
