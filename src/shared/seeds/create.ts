/** Create the validated example-data blueprint through the same record
 *  commands as the admin pages and the JSON API. Every generated listing is
 *  free: the page exists for local development and staging. */

import type { BlindIndex } from "#crypto/sealed.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { executeBatch } from "#db/client.ts";
import { generateUniqueGroupSlug } from "#db/groups.ts";
import { chunk, range } from "#fp";
import { itemLinkTargets } from "#shared/item-links/target.ts";
import { generateUniqueListingSlug } from "#shared/listings-actions.ts";
import type { GroupInput } from "#shared/records/group-fields.ts";
import { groupRecord } from "#shared/records/groups.ts";
import {
  type PreparedListingBaseJoins,
  persistListingBaseJoins,
  prepareListingBaseJoins,
} from "#shared/records/listing-base-joins.ts";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { listingRecord } from "#shared/records/listings.ts";
import { reviewRecord } from "#shared/records/reviews.ts";
import type { WriteVerdict } from "#shared/rest/record-contract.ts";
import { createResultOf } from "#shared/rest/write-error.ts";
import { okResult } from "#shared/result.ts";
import { prepareAttendee } from "#shared/seeds/attendees.ts";
import type {
  SeedBlueprint,
  SeedListing,
  SeedReview,
} from "#shared/seeds/blueprint.ts";
import type { GroupDraft } from "#shared/seeds/draft.ts";
import { customerQuantities, customerTotal } from "#shared/seeds/quantities.ts";
import { rowsAt } from "#shared/seeds/rows.ts";
import type { SlugWithIndex } from "#shared/slug.ts";
import type { DayPrices } from "#types";

export type SeedResult = {
  attendeesCreated: number;
  groupsCreated: number;
  listingsCreated: number;
  reviewsCreated: number;
};

export type SeedCreate =
  | { ok: true; result: SeedResult }
  | { error: string; ok: false; result: SeedResult };

type Progress = {
  groups: { group: GroupDraft; id: number }[];
  listings: { id: number; listing: SeedListing }[];
  reviews: number;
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
  groupsCreated: progress.groups.length,
  listingsCreated: progress.listings.length,
  reviewsCreated: progress.reviews,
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

/** A free price for each day count that a customer can choose. A listing with
 *  a fixed day count holds none. */
const freeDayPrices = (listing: SeedListing): DayPrices =>
  listing.customisableDays
    ? Object.fromEntries(
        range(1, listing.durationDays + 1).map((days) => [days, 0]),
      )
    : {};

const groupInput = (
  group: GroupDraft,
  slug: SlugWithIndex<BlindIndex>,
): GroupInput => ({
  ...slug,
  description: group.description,
  hidden: group.hidden,
  isPackage: group.isPackage,
  name: group.name,
});

const listingInput = (
  listing: SeedListing,
  slug: SlugWithIndex<BlindIndex>,
  groupIds: number[],
): ListingInput => ({
  ...slug,
  customisableDays: listing.customisableDays,
  dayPrices: freeDayPrices(listing),
  description: listing.description,
  durationDays: listing.durationDays,
  groupIds,
  listingType: listing.listingType,
  location: listing.location,
  maxAttendees: listing.maxAttendees,
  maxPrice: 0,
  maxQuantity: 4,
  name: listing.name,
});

/** Run the next stage only when every earlier stage passed. */
const andThen = async (
  earlier: Promise<StepAnswer>,
  next: (progress: Progress) => Promise<StepAnswer>,
): Promise<StepAnswer> => {
  const answer = await earlier;
  return answer.ok ? next(answer.progress) : answer;
};

/** Run one step for each item, in draft order. The first refusal ends the
 *  run. */
const runSteps = <Item>(
  items: readonly Item[],
  progress: Progress,
  step: (progress: Progress, item: Item) => Promise<StepAnswer>,
): Promise<StepAnswer> =>
  items.reduce<Promise<StepAnswer>>(
    (earlier, item) => andThen(earlier, (reached) => step(reached, item)),
    Promise.resolve({ ok: true, progress }),
  );

const createGroups = (blueprint: SeedBlueprint): Promise<StepAnswer> =>
  runSteps(
    blueprint.groups,
    { groups: [], listings: [], reviews: 0 },
    async (progress, group) => {
      const slug = await generateUniqueGroupSlug();
      const verdict = await groupRecord.create(groupInput(group, slug));
      return writtenStep(
        verdict,
        progress,
        (row) => ({
          ...progress,
          groups: [...progress.groups, { group, id: row.id }],
        }),
        "Group not found",
      );
    },
  );

/** The ids of the created groups that hold the listing at this draft index. A
 *  listing in a package group is a member of the package: one unit, at the
 *  price of the listing. */
const groupIdsOf = (progress: Progress, listingIndex: number): number[] =>
  progress.groups
    .filter(({ group }) => group.members.includes(listingIndex))
    .map(({ id }) => id);

const createListings = (
  blueprint: SeedBlueprint,
  groups: Progress,
): Promise<StepAnswer> =>
  runSteps(blueprint.listings, groups, async (progress, listing) => {
    const slug = await generateUniqueListingSlug();
    const verdict = await listingRecord.create<PreparedListingBaseJoins>(
      listingInput(
        listing,
        slug,
        groupIdsOf(progress, progress.listings.length),
      ),
      {
        persist: (tx, id, value) => persistListingBaseJoins(tx, id, value),
        prepare: async (value) => okResult(prepareListingBaseJoins(value)),
      },
    );
    return writtenStep(
      verdict,
      progress,
      (row) => ({
        ...progress,
        listings: [...progress.listings, { id: row.id, listing }],
      }),
      "Listing not found",
    );
  });

/** The link targets of the created rows that one review names. */
const linkTargets = (
  kind: "group" | "listing",
  links: readonly number[],
  created: readonly { id: number }[],
) => rowsAt(links, created).map(({ id }) => itemLinkTargets.of(kind)(id));

const createReviews = (
  blueprint: SeedBlueprint,
  created: Progress,
): Promise<StepAnswer> =>
  runSteps(
    blueprint.reviews,
    created,
    async (progress, { groups, listings, ...review }: SeedReview) => {
      const verdict = await reviewRecord.create({
        ...review,
        items: [
          ...linkTargets("listing", listings, progress.listings),
          ...linkTargets("group", groups, progress.groups),
        ],
      });
      return writtenStep(
        verdict,
        progress,
        () => ({ ...progress, reviews: progress.reviews + 1 }),
        "Review not found",
      );
    },
  );

/** Add the free customer rows for every listing, and count them. */
const seedAttendees = async (progress: Progress): Promise<number> => {
  for (const { id, listing } of progress.listings) {
    // A daily booking holds the days it covers. A standard booking holds none.
    const span = dateToStartEnd(
      listing.listingType === "daily" ? listing.date : null,
      listing.durationDays,
    );
    const quantities = customerQuantities(
      listing.customers,
      listing.maxAttendees,
    );
    for (const batch of chunk(50)(quantities)) {
      const pairs = await Promise.all(
        batch.map((quantity) => prepareAttendee(id, quantity, span)),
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
  const written = await [createListings, createReviews].reduce(
    (earlier, stage) =>
      andThen(earlier, (progress) => stage(blueprint, progress)),
    createGroups(blueprint),
  );
  if (!written.ok) return failed(written);
  const attendees = await seedAttendees(written.progress);
  return { ok: true, result: seedResult(written.progress, attendees) };
};
