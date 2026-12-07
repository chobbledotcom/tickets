/** Create the validated example-data blueprint through the same record
 *  commands as the admin pages and the JSON API. Every generated listing is
 *  free: the page exists for local development and staging. */

import type { BlindIndex } from "#crypto/sealed.ts";
import { executeBatch } from "#db/client.ts";
import { chunk } from "#fp";
import { generateUniqueListingSlug } from "#shared/listings-actions.ts";
import {
  type PreparedListingBaseJoins,
  persistListingBaseJoins,
  prepareListingBaseJoins,
} from "#shared/records/listing-base-joins.ts";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { listingRecord } from "#shared/records/listings.ts";
import type { WriteVerdict } from "#shared/rest/record-contract.ts";
import { createResultOf } from "#shared/rest/write-error.ts";
import { okResult } from "#shared/result.ts";
import { prepareAttendee } from "#shared/seeds/attendees.ts";
import type { SeedBlueprint, SeedListing } from "#shared/seeds/blueprint.ts";
import { customerQuantities, customerTotal } from "#shared/seeds/quantities.ts";
import type { SlugWithIndex } from "#shared/slug.ts";

export type SeedResult = {
  attendeesCreated: number;
  listingsCreated: number;
};

export type SeedCreate =
  | { ok: true; result: SeedResult }
  | { error: string; ok: false; result: SeedResult };

type Progress = {
  listings: { id: number; listing: SeedListing }[];
};

type StepAnswer =
  | { ok: true; progress: Progress }
  | {
      error: string;
      ok: false;
      progress: Progress;
    };

type StepFailure = Extract<StepAnswer, { ok: false }>;

const seedResult = (
  progress: Progress,
  attendeesCreated: number,
): SeedResult => ({
  attendeesCreated,
  listingsCreated: progress.listings.length,
});

/** A refused step ends the run before any customer row is written. */
const failed = (answer: StepFailure): SeedCreate => ({
  error: answer.error,
  ok: false,
  result: seedResult(answer.progress, 0),
});

/** Turn one create verdict into a step answer. A refusal keeps the progress
 *  so far. */
const writtenStep = <Row>(
  verdict: WriteVerdict<Row>,
  progress: Progress,
  next: (row: Row) => Progress,
  missing: string,
): StepAnswer => {
  const created = createResultOf(verdict, missing);
  return created.ok
    ? { ok: true, progress: next(created.row) }
    : { error: created.error, ok: false, progress };
};

const listingInput = (
  listing: SeedListing,
  slug: SlugWithIndex<BlindIndex>,
): ListingInput => ({
  ...slug,
  description: listing.description,
  location: listing.location,
  maxAttendees: listing.maxAttendees,
  maxPrice: 0,
  maxQuantity: 4,
  name: listing.name,
});

/** Run one step for each item, in draft order. The first refusal ends the
 *  run. */
const runSteps = <Item>(
  items: readonly Item[],
  progress: Progress,
  step: (progress: Progress, item: Item) => Promise<StepAnswer>,
): Promise<StepAnswer> =>
  items.reduce<Promise<StepAnswer>>(
    async (earlier, item) => {
      const answer = await earlier;
      return answer.ok ? step(answer.progress, item) : answer;
    },
    Promise.resolve({ ok: true, progress }),
  );

const createListings = (blueprint: SeedBlueprint): Promise<StepAnswer> =>
  runSteps(blueprint.listings, { listings: [] }, async (progress, listing) => {
    const slug = await generateUniqueListingSlug();
    const verdict = await listingRecord.create<PreparedListingBaseJoins>(
      listingInput(listing, slug),
      {
        persist: (tx, id, value) => persistListingBaseJoins(tx, id, value),
        prepare: async (value) => okResult(prepareListingBaseJoins(value)),
      },
    );
    return writtenStep(
      verdict,
      progress,
      (row) => ({
        listings: [...progress.listings, { id: row.id, listing }],
      }),
      "Listing not found",
    );
  });

/** Add the free customer rows for every listing, and count them. */
const seedAttendees = async (progress: Progress): Promise<number> => {
  for (const { id, listing } of progress.listings) {
    const quantities = customerQuantities(
      listing.customers,
      listing.maxAttendees,
    );
    for (const batch of chunk(50)(quantities)) {
      const pairs = await Promise.all(
        batch.map((quantity) => prepareAttendee(id, quantity)),
      );
      await executeBatch(pairs.flat());
    }
  }
  return customerTotal(progress.listings.map(({ listing }) => listing));
};

/** Create the whole blueprint. A record refusal ends the run and reports what
 *  already exists. A database failure throws with its own message. */
export const createSeedBlueprint = async (
  blueprint: SeedBlueprint,
): Promise<SeedCreate> => {
  const listings = await createListings(blueprint);
  if (!listings.ok) return failed(listings);
  const attendees = await seedAttendees(listings.progress);
  return { ok: true, result: seedResult(listings.progress, attendees) };
};
