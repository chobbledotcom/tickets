/** Create the validated example-data blueprint through the same record
 *  commands as the admin pages and the JSON API. Every generated listing is
 *  free: the page exists for local development and staging. */

import type { BlindIndex } from "#crypto/sealed.ts";
import { executeBatch } from "#db/client.ts";
import { settingsRead } from "#db/settings/read.ts";
import { chunk } from "#fp";
import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import { storedListingFields } from "#shared/listing-fields.ts";
import { generateUniqueListingSlug } from "#shared/listings-actions.ts";
import {
  type PreparedListingBaseJoins,
  persistListingBaseJoins,
  prepareListingBaseJoins,
} from "#shared/records/listing-base-joins.ts";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { listingRecord } from "#shared/records/listings.ts";
import type { WriteVerdict } from "#shared/rest/record-contract.ts";
import { okResult } from "#shared/result.ts";
import { prepareAttendee } from "#shared/seeds/attendees.ts";
import type { SeedBlueprint, SeedListing } from "#shared/seeds/blueprint.ts";
import { customerQuantities, customerTotal } from "#shared/seeds/quantities.ts";

export type SeedResult = {
  attendeesCreated: number;
  listingsCreated: number;
};

export type SeedCreate =
  | { ok: true; result: SeedResult }
  | { error: string; ok: false; result: SeedResult };

type Progress = {
  listings: { id: number }[];
};

type StepAnswer =
  | { ok: true; progress: Progress }
  | {
      error: string;
      ok: false;
      progress: Progress;
    };

type StepFailure = Extract<StepAnswer, { ok: false }>;

const failed = (answer: StepFailure): SeedCreate => ({
  error: answer.error,
  ok: false,
  result: seedResult(answer.progress),
});

const seedResult = (progress: Progress): SeedResult => ({
  attendeesCreated: 0,
  listingsCreated: progress.listings.length,
});

/** Turn one record verdict into a step answer, or name the record that the
 *  write refused. */
const writtenStep = <Row>(
  verdict: WriteVerdict<Row>,
  progress: Progress,
  next: (row: Row) => Progress,
  what: string,
): StepAnswer =>
  verdict.kind === "written"
    ? { ok: true, progress: next(verdict.row) }
    : {
        error:
          verdict.kind === "refused"
            ? verdict.message
            : `The ${what} was not written`,
        ok: false,
        progress,
      };

const listingInput = (
  listing: SeedListing,
  slug: string,
  slugIndex: BlindIndex,
): ListingInput => ({
  active: true,
  assignBuiltSite: false,
  bookableAlone: false,
  bookableDays: [...VALID_DAY_NAMES],
  canPayMore: false,
  closesAt: null,
  customisableDays: false,
  date: "",
  dayPrices: {},
  description: listing.description,
  durationDays: 1,
  fields: storedListingFields("email"),
  hidden: false,
  initialSiteMonths: 0,
  listingType: "standard",
  location: listing.location,
  maxAttendees: listing.maxAttendees,
  maximumDaysAfter: 90,
  maxPrice: 0,
  maxQuantity: 4,
  minimumDaysBefore: 1,
  minQuantity: 1,
  monthsPerUnit: 0,
  name: listing.name,
  nonTransferable: false,
  purchaseOnly: false,
  recurringInterval: "",
  recurringPrice: 0,
  slug,
  slugIndex,
  thankYouUrl: "",
  unitPrice: 0,
  useDefaults: false,
  usesLogistics: false,
  webhookUrl: "",
});

/** Create every listing, in draft order. */
const runSteps = async <Item>(
  items: readonly Item[],
  progress: Progress,
  step: (progress: Progress, item: Item) => Promise<StepAnswer>,
  index = 0,
): Promise<StepAnswer> => {
  if (index >= items.length) return { ok: true, progress };
  const answer = await step(progress, items[index]!);
  return answer.ok ? runSteps(items, answer.progress, step, index + 1) : answer;
};

const createListings = (blueprint: SeedBlueprint): Promise<StepAnswer> =>
  runSteps(blueprint.listings, { listings: [] }, async (progress, listing) => {
    const slug = await generateUniqueListingSlug();
    const verdict = await listingRecord.create<PreparedListingBaseJoins>(
      listingInput(listing, slug.slug, slug.slugIndex),
      {
        persist: (tx, id, value) => persistListingBaseJoins(tx, id, value),
        prepare: async (value) => okResult(prepareListingBaseJoins(value)),
      },
    );
    return writtenStep(
      verdict,
      progress,
      (row) => ({ listings: [...progress.listings, { id: row.id }] }),
      `listing "${listing.name}"`,
    );
  });

/** Add the free customer rows for every listing. */
const seedAttendees = async (
  blueprint: SeedBlueprint,
  progress: Progress,
): Promise<number> => {
  for (const [index, listing] of blueprint.listings.entries()) {
    const created = progress.listings[index];
    if (created === undefined || listing.customers === 0) continue;
    const quantities = customerQuantities(
      listing.customers,
      listing.maxAttendees,
    );
    for (const batch of chunk(50)(quantities)) {
      const pairs = await Promise.all(
        batch.map((quantity) => prepareAttendee(created.id, quantity)),
      );
      await executeBatch(pairs.flat());
    }
  }
  return customerTotal(blueprint.listings);
};

/** Create the whole blueprint. A record refusal ends the run and reports what
 *  already exists. A database failure throws with its own message. */
export const createSeedBlueprint = async (
  blueprint: SeedBlueprint,
): Promise<SeedCreate> => {
  if (!settingsRead.publicKey) throw new Error("Public key not configured");
  const listings = await createListings(blueprint);
  if (!listings.ok) return failed(listings);
  const attendees = await seedAttendees(blueprint, listings.progress);
  return {
    ok: true,
    result: {
      attendeesCreated: attendees,
      listingsCreated: listings.progress.listings.length,
    },
  };
};
