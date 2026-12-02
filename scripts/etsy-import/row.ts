/** One Etsy snapshot row to one Tickets listing.
 *
 *  A row either links to a listing the site already has or creates a hidden
 *  one. The Etsy id is the durable link. An existing listing takes its price
 *  and description; it keeps its name, visibility and links.
 */

import type { ImportOptions } from "#scripts/etsy-import/flags.ts";
import {
  chooseListing,
  cleanListingName,
  type ListingChoice,
  type ListingRef,
} from "#scripts/etsy-import/match.ts";
import { mirrorImages } from "#scripts/etsy-import/mirror.ts";
import {
  emptyImageReport,
  type RowImageReport,
  type RowReport,
} from "#scripts/etsy-import/report.ts";
import type {
  SiteGateway,
  SiteImage,
  SiteLink,
  SiteSource,
} from "#scripts/etsy-import/site.ts";
import type { EtsySnapshotRow } from "#scripts/etsy-import/snapshot.ts";
import { toMinorUnits } from "#shared/currency.ts";
import { errorMessage } from "#shared/error-message.ts";
import type {
  CreateListingBody,
  UpdateListingBody,
} from "#shared/records/listing-body.ts";

type PriceDecision =
  | { readonly kind: "known"; readonly minor: number }
  | { readonly kind: "pending" };

type Chosen =
  | {
      readonly kind: "create";
      readonly price: PriceDecision;
      readonly score: null;
      readonly via: "create";
    }
  | {
      readonly kind: "linked";
      readonly listing: ListingRef;
      readonly price: PriceDecision;
      readonly score: null;
      readonly via: "link";
    }
  | {
      readonly kind: "link";
      readonly listing: ListingRef;
      readonly price: PriceDecision;
      readonly score: number | null;
      readonly via: "exact" | "fuzzy" | "manual";
    };

type ImportableChoice = Exclude<
  ListingChoice,
  { kind: "ambiguous" | "broken-link" | "manual-missing" | "no-title" }
>;

type ChoiceFault = Exclude<ListingChoice, ImportableChoice>;

/** The price this run may write, or the reason it may not. A price in another
 *  currency is never converted: the site stores one currency. */
const priceOf = (
  row: EtsySnapshotRow,
  wanted: string | null,
): PriceDecision => {
  const price = row.price;
  if (price === null || wanted === null || price.currency !== wanted)
    return { kind: "pending" };
  return { kind: "known", minor: toMinorUnits(price.amount, wanted) };
};

/** The body that creates one hidden product listing. The price is zero when
 *  the snapshot does not name a price in the wanted currency. */
const listingBody = (
  row: EtsySnapshotRow,
  price: PriceDecision,
): CreateListingBody => ({
  description: row.description,
  fields: "email",
  hidden: true,
  listing_type: "standard",
  max_attendees: 100,
  max_quantity: 10,
  name: cleanListingName(row.title),
  unit_price: price.kind === "known" ? price.minor : 0,
});

const errorRow = (row: EtsySnapshotRow, message: string): RowReport => ({
  action: "error",
  errors: [message],
  etsyId: row.id,
  images: emptyImageReport(),
  listingId: null,
  price: "pending",
  score: null,
  title: row.title,
  via: null,
});

type RowResult = {
  readonly action: RowReport["action"];
  readonly chosen: Chosen;
  readonly errors: readonly string[];
  readonly images: RowImageReport;
  readonly listingId: number | null;
  readonly price: RowReport["price"];
  readonly row: EtsySnapshotRow;
};

const resultRow = ({
  action,
  chosen,
  errors,
  images,
  listingId,
  price,
  row,
}: RowResult): RowReport => ({
  action,
  errors,
  etsyId: row.id,
  images,
  listingId,
  price,
  score: chosen.score,
  title: row.title,
  via: chosen.via,
});

const isImportable = (choice: ListingChoice): choice is ImportableChoice =>
  choice.kind !== "ambiguous" &&
  choice.kind !== "broken-link" &&
  choice.kind !== "manual-missing" &&
  choice.kind !== "no-title";

/** The operator-facing reason a choice cannot be imported. */
const choiceError = (choice: ChoiceFault): string => {
  switch (choice.kind) {
    case "ambiguous":
      return `Several listings match this Etsy title: ${choice.candidates
        .map((listing) => listing.name)
        .join(", ")}. Use --link to choose one.`;
    case "broken-link":
      return `The Etsy link points to listing ${choice.linkId}, which is not on the site.`;
    case "manual-missing":
      return `--link names listing ${choice.listingId}, which is not on the site.`;
    case "no-title":
      return "The Etsy row has no title.";
  }
};

/** Turn a matched choice into the work the row needs. */
const planOf = (choice: ImportableChoice, price: PriceDecision): Chosen => {
  if (choice.kind === "create") {
    return { kind: "create", price, score: null, via: "create" };
  }
  if (choice.kind === "linked") {
    return {
      kind: "linked",
      listing: choice.listing,
      price,
      score: null,
      via: "link",
    };
  }
  return {
    kind: "link",
    listing: choice.listing,
    price,
    score: choice.kind === "fuzzy" ? choice.score : null,
    via: choice.kind,
  };
};

const planReport = (row: EtsySnapshotRow, chosen: Chosen): RowReport =>
  resultRow({
    action:
      chosen.kind === "create"
        ? "would-create"
        : chosen.kind === "linked"
          ? "would-update"
          : "would-link",
    chosen,
    errors: [],
    images: emptyImageReport(),
    listingId: chosen.kind === "create" ? null : chosen.listing.id,
    price: chosen.price.kind === "known" ? "updated" : "pending",
    row,
  });

/** The source id, or a fault when a run has no Etsy source. */
const sourceIdOf = (source: SiteSource | null): number => {
  if (source === null) throw new Error("The Etsy source is missing.");
  return source.id;
};

/** Run one write and answer its fault, or null when it completed. */
const guarded = (run: () => Promise<unknown>): Promise<string | null> =>
  run().then(
    () => null,
    (error: unknown) => errorMessage(error),
  );

/** Link one row to an existing listing. A link fault leaves the listing
 *  untouched for the next run. */
const linkRow = (
  gateway: SiteGateway,
  source: SiteSource | null,
  listingId: number,
  etsyId: string,
): Promise<string | null> =>
  guarded(async () => {
    await gateway.createLink(sourceIdOf(source), listingId, etsyId);
  });

/** Write the price and description of an existing listing. An omitted price
 *  leaves the stored price alone; a row with no description does not erase
 *  the stored words. */
const updateDetails = (
  gateway: SiteGateway,
  listingId: number,
  row: EtsySnapshotRow,
  price: PriceDecision,
): Promise<string | null> => {
  const body: UpdateListingBody = {
    ...(row.description === "" ? {} : { description: row.description }),
    ...(price.kind === "known" ? { unit_price: price.minor } : {}),
  };
  if (body.description === undefined && body.unit_price === undefined) {
    return Promise.resolve(null);
  }
  return guarded(() => gateway.updateListing(listingId, body));
};

type RowWork = {
  readonly chosen: Chosen;
  readonly gateway: SiteGateway;
  readonly images: SiteImage[];
  readonly options: ImportOptions;
  readonly request: typeof fetch;
  readonly row: EtsySnapshotRow;
  readonly source: SiteSource | null;
};

/** Mirror one listing's images and answer the row report. */
const mirrorRow = async (
  work: RowWork,
  action: RowReport["action"],
  listingId: number,
  price: RowReport["price"],
): Promise<RowReport> => {
  const mirrored = await mirrorImages(
    {
      gateway: work.gateway,
      listingId,
      request: work.request,
      row: work.row,
    },
    work.images,
    work.options.imageLimit,
  );
  return resultRow({
    action,
    chosen: work.chosen,
    errors: mirrored.errors,
    images: mirrored.report,
    listingId,
    price,
    row: work.row,
  });
};

/** Create a new listing, link it to Etsy, then mirror its images. */
const createRow = async (work: RowWork): Promise<RowReport> => {
  const { chosen, gateway, row, source } = work;
  let listingId: number; // single-assignment-ignore: The create result or its error names the row.
  try {
    listingId = await gateway.createListing(listingBody(row, chosen.price));
  } catch (error) {
    return errorRow(row, errorMessage(error));
  }
  const price = chosen.price.kind === "known" ? "updated" : "pending";
  const linkError = await linkRow(gateway, source, listingId, row.id);
  if (linkError !== null) {
    return resultRow({
      action: "created",
      chosen,
      errors: [linkError],
      images: emptyImageReport(),
      listingId,
      price,
      row,
    });
  }
  return mirrorRow(work, "created", listingId, price);
};

/** Link an existing listing, or answer the row fault. */
const linkExisting = async (
  work: RowWork,
  listingId: number,
): Promise<RowReport | "linked"> => {
  const fault = await linkRow(
    work.gateway,
    work.source,
    listingId,
    work.row.id,
  );
  return fault === null ? "linked" : errorRow(work.row, fault);
};

/** Link or update an existing listing, then mirror its images. */
const updateRow = async (
  work: RowWork & { readonly chosen: Exclude<Chosen, { kind: "create" }> },
): Promise<RowReport> => {
  const { chosen } = work;
  const listingId = chosen.listing.id;
  let action: RowReport["action"] = "updated"; // single-assignment-ignore: The link result names the row action.
  if (chosen.kind === "link") {
    const linked = await linkExisting(work, listingId);
    if (linked !== "linked") return linked;
    action = "linked";
  }
  const detailsError = await updateDetails(
    work.gateway,
    listingId,
    work.row,
    chosen.price,
  );
  if (detailsError !== null) {
    return resultRow({
      action: "error",
      chosen,
      errors: [detailsError],
      images: emptyImageReport(),
      listingId,
      price: "pending",
      row: work.row,
    });
  }
  return mirrorRow(
    work,
    action,
    listingId,
    chosen.price.kind === "known" ? "updated" : "pending",
  );
};

export type RowInput = Omit<RowWork, "chosen"> & {
  readonly links: ReadonlyMap<string, SiteLink>;
  readonly listings: readonly ListingRef[];
};

/** Import one snapshot row. */
export const importRow = async (input: RowInput): Promise<RowReport> => {
  const link = input.links.get(input.row.id);
  if (link !== undefined && link.linkType !== "listing") {
    return errorRow(
      input.row,
      `The Etsy link for ${input.row.id} points at a ${link.linkType}.`,
    );
  }
  const choice = chooseListing({
    fuzzy: input.options.fuzzy,
    linkedId: link?.linkId ?? null,
    listings: input.listings,
    manualId: input.options.links.get(input.row.id) ?? null,
    minScore: input.options.minScore,
    title: input.row.title,
  });
  if (!isImportable(choice)) return errorRow(input.row, choiceError(choice));
  const chosen = planOf(choice, priceOf(input.row, input.options.currency));
  if (input.options.plan) return planReport(input.row, chosen);
  return chosen.kind === "create"
    ? createRow({ ...input, chosen })
    : updateRow({ ...input, chosen });
};
