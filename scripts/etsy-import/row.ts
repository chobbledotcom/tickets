/** One Etsy snapshot row to one Tickets listing.
 *
 *  A row either links to a listing the site already has or creates a hidden
 *  one. The Etsy id is the durable link. An existing listing keeps its name,
 *  description, visibility and links; the import writes its price and images.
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
import {
  ETSY_SOURCE_NAME,
  type SiteGateway,
  type SiteImage,
  type SiteSource,
} from "#scripts/etsy-import/site.ts";
import type { EtsySnapshotRow } from "#scripts/etsy-import/snapshot.ts";
import { errorMessage } from "#shared/error-message.ts";
import type { CreateListingBody } from "#shared/records/listing-body.ts";

type PriceDecision =
  | { readonly kind: "known"; readonly minor: number }
  | { readonly kind: "pending" };

/** The decimal places one currency uses, from the platform locale data. */
const minorUnits = (amount: number, currency: string): number => {
  const places = Number(
    new Intl.NumberFormat("en", {
      currency,
      style: "currency",
    }).resolvedOptions().minimumFractionDigits,
  );
  return Math.round(amount * 10 ** places);
};

type RowPlan =
  | { readonly kind: "create" }
  | { readonly kind: "link"; readonly listing: ListingRef }
  | { readonly kind: "linked"; readonly listing: ListingRef };

type Chosen = {
  readonly plan: RowPlan;
  readonly price: PriceDecision;
  readonly score: number | null;
  readonly via: NonNullable<RowReport["via"]>;
};

type ImportableChoice = Exclude<
  ListingChoice,
  { kind: "ambiguous" | "broken-link" | "manual-missing" | "no-title" }
>;

type ChoiceFault = Exclude<ListingChoice, ImportableChoice>;

/** The price this run may write, or the reason it may not. A price in another
 *  currency is never converted: the site stores one currency. */
const priceOf = (row: EtsySnapshotRow, wanted: string): PriceDecision => {
  const price = row.price;
  if (price === null || price.currency !== wanted) return { kind: "pending" };
  return { kind: "known", minor: minorUnits(price.amount, wanted) };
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

/** The one Etsy link for a row, or null. More than one link, or a link to
 *  another record kind, is a conflict for the operator. */
const etsyLinkFor = async (
  gateway: SiteGateway,
  etsyId: string,
): Promise<number | null> => {
  const links = (await gateway.lookupLinks(etsyId)).filter(
    (link) => link.sourceName === ETSY_SOURCE_NAME,
  );
  if (links.length > 1) {
    throw new Error(`The site has more than one Etsy link for ${etsyId}.`);
  }
  const link = links[0];
  if (link === undefined) return null;
  if (link.linkType !== "listing") {
    throw new Error(
      `The Etsy link for ${etsyId} points at a ${link.linkType}.`,
    );
  }
  return link.linkId;
};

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
    return { plan: { kind: "create" }, price, score: null, via: "create" };
  }
  if (choice.kind === "linked") {
    return {
      plan: { kind: "linked", listing: choice.listing },
      price,
      score: null,
      via: "link",
    };
  }
  return {
    plan: { kind: "link", listing: choice.listing },
    price,
    score: choice.kind === "fuzzy" ? choice.score : null,
    via: choice.kind,
  };
};

const planReport = (row: EtsySnapshotRow, chosen: Chosen): RowReport =>
  resultRow({
    action:
      chosen.plan.kind === "create"
        ? "would-create"
        : chosen.plan.kind === "linked"
          ? "would-update"
          : "would-link",
    chosen,
    errors: [],
    images: emptyImageReport(),
    listingId: chosen.plan.kind === "create" ? null : chosen.plan.listing.id,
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

/** Write the price of an existing listing, when the snapshot has one. */
const updatePrice = (
  gateway: SiteGateway,
  listingId: number,
  price: PriceDecision,
): Promise<string | null> =>
  price.kind === "known"
    ? guarded(() =>
        gateway.updateListing(listingId, { unit_price: price.minor }),
      )
    : Promise.resolve(null);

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
  let listingId: number;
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
  work: RowWork,
  plan: Exclude<RowPlan, { kind: "create" }>,
): Promise<RowReport> => {
  const { chosen } = work;
  const listingId = plan.listing.id;
  let action: RowReport["action"] = "updated";
  if (plan.kind === "link") {
    const linked = await linkExisting(work, listingId);
    if (linked !== "linked") return linked;
    action = "linked";
  }
  const priceError = await updatePrice(work.gateway, listingId, chosen.price);
  if (priceError !== null) {
    return resultRow({
      action: "error",
      chosen,
      errors: [priceError],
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
  readonly listings: readonly ListingRef[];
};

/** Import one snapshot row. */
export const importRow = async (input: RowInput): Promise<RowReport> => {
  let linkId: number | null;
  try {
    linkId = await etsyLinkFor(input.gateway, input.row.id);
  } catch (error) {
    return errorRow(input.row, errorMessage(error));
  }
  const choice = chooseListing({
    fuzzy: input.options.fuzzy,
    linkedId: linkId,
    listings: input.listings,
    manualId: input.options.links.get(input.row.id) ?? null,
    minScore: input.options.minScore,
    title: input.row.title,
  });
  if (!isImportable(choice)) return errorRow(input.row, choiceError(choice));
  const chosen = planOf(choice, priceOf(input.row, input.options.currency));
  if (input.options.plan) return planReport(input.row, chosen);
  return chosen.plan.kind === "create"
    ? createRow({ ...input, chosen })
    : updateRow({ ...input, chosen }, chosen.plan);
};
