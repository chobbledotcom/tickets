import { listingActivityPart } from "#db/activity-log.ts";
import { attributeChoicesPart } from "#db/attributes.ts";
import { choicePart } from "#db/choice-part.ts";
import { type PagePart, projectPart } from "#db/fill-together.ts";
import { itemGallery } from "#db/images.ts";
import {
  listingQuestionIdsPart,
  questionOptionsPart,
} from "#db/questions/queries.ts";
import { listingStockPart } from "#db/stock/item-listings.ts";
import type { PageCtx } from "#routes/admin/entity-pages.ts";
import type { AssignPageContext } from "#routes/admin/listings-switch.ts";
import { imageChoicesOf } from "#shared/images/picker.ts";
import { itemLinkTargets } from "#shared/item-links/target.ts";
import { IMAGE_ORDERS } from "#shared/ordered-lists.ts";
import { ActivityLogTable } from "#templates/admin/activity-log.tsx";
import { ListingQrPanel } from "#templates/admin/listing-qr.tsx";
import { ListingEditPanel } from "#templates/admin/listings/edit-panel.tsx";
import { ListingImagesPanel } from "#templates/admin/listings/listing-images.tsx";
import { ListingAttributesPanel } from "#templates/admin/settings/attributes.tsx";
import { ListingQuestionsPanel } from "#templates/admin/settings/questions.tsx";
import { ListingStockPanel } from "#templates/admin/stock/item-listings.tsx";
import type { ListingWithCount } from "#types";
import type {
  ListingPanel,
  ListingRead,
  LoadedListing,
} from "./listing-page-data.ts";
import { EMPTY_QR_VALUES, loadQrFormContext } from "./listing-qr.ts";
import { loadListingEditData } from "./listings-parents.ts";

/** The form uses stored values, not the defaults on the public page. */
export const listingEdit: ListingRead = async ({ listing, session, prime }) => {
  const data = await loadListingEditData(listing.id, prime);
  return { render: () => ListingEditPanel({ ...data, session }) };
};

/** A refused save must keep the submitted choices. */
export const loadListingEditPanel = async (
  { listing }: LoadedListing,
  ctx: PageCtx,
  error?: string,
  selectedGroupIds?: number[],
  assignUndatedDay?: AssignPageContext,
  selectedCategoryIds?: readonly number[],
): Promise<JSX.Element> => {
  const ctxData = await loadListingEditData(listing.id);
  return ListingEditPanel({
    ...ctxData,
    assignUndatedDay,
    error,
    // On a rejected save re-render the checkboxes the operator submitted, not
    // the stored set, so their group changes are not silently dropped.
    selectedCategoryIds: selectedCategoryIds ?? ctxData.selectedCategoryIds,
    selectedGroupIds: selectedGroupIds ?? ctxData.selectedGroupIds,
    session: ctx.session,
  });
};

const listingPanel =
  <Data>(
    part: (id: number) => PagePart<Data>,
    render: (listing: ListingWithCount, data: Data) => JSX.Element,
  ): ListingPanel =>
  (listing) =>
    projectPart(part(listing.id), (data) => render(listing, data));

export const listingImages = listingPanel(
  (id) => itemGallery(itemLinkTargets.of("listing")(id)),
  ({ id }, selected) =>
    ListingImagesPanel({
      action: `/admin/listing/${id}/images`,
      reorder: IMAGE_ORDERS.listing.column(id),
      selected: imageChoicesOf(selected),
    }),
);

const listingChoicePanel = <Item>(
  choices: (id: number) => PagePart<{ options: Item[]; selected: number[] }>,
  render: (
    listing: ListingWithCount,
    options: Item[],
    selected: Set<number>,
  ) => JSX.Element,
) =>
  listingPanel(choices, (listing, { options, selected }) =>
    render(listing, options, new Set(selected)),
  );

export const listingQuestions = listingChoicePanel(
  (id) =>
    choicePart({
      options: questionOptionsPart(),
      selected: listingQuestionIdsPart(id),
    }),
  (listing, allQuestions, assignedIds) =>
    ListingQuestionsPanel({ allQuestions, assignedIds, listing }),
);

export const listingAttributes = listingChoicePanel(
  (id) => attributeChoicesPart("listing", id),
  (listing, attributes, selectedOptionIds) =>
    ListingAttributesPanel({ attributes, listing, selectedOptionIds }),
);

export const listingStock = listingPanel(listingStockPart, ({ id }, stock) =>
  ListingStockPanel({ ...stock, listingId: id }),
);

export const listingActivity = listingPanel(
  listingActivityPart,
  (_listing, entries) => ActivityLogTable({ entries }),
);

/** Build the QR tab. A child without a standalone page does not show this tab. */
export const loadListingQrPanel = async ({
  listing,
}: LoadedListing): Promise<JSX.Element> => {
  const { bookableDates, canDirectCheckout } = await loadQrFormContext(listing);
  return ListingQrPanel({
    bookableDates,
    canDirectCheckout,
    listing,
    // The pristine form opens at the smallest quantity the listing sells, so
    // the required number box never starts below its own minimum.
    values: { ...EMPTY_QR_VALUES, quantity: String(listing.minQuantity) },
  });
};
