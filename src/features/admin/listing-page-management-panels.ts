import { attributeChoicesPart } from "#db/attributes.ts";
import { choicePart } from "#db/choice-part.ts";
import { type PagePart, readPart } from "#db/fill-together.ts";
import { getImagesForItem } from "#db/images.ts";
import {
  listingQuestionIdsPart,
  questionOptionsPart,
} from "#db/questions/queries.ts";
import { tables } from "#db/select/tables.ts";
import { listingStockData } from "#db/stock/item-listings.ts";
import type { PageCtx } from "#routes/admin/entity-pages.ts";
import type { AssignCard } from "#routes/admin/listings-switch.ts";
import type { FormParams } from "#shared/form-data.ts";
import { imageChoicesOf } from "#shared/images/picker.ts";
import { IMAGE_ORDERS } from "#shared/ordered-lists.ts";
import { requireValue } from "#shared/required-value.ts";
import { reviewEdit } from "#shared/rest/review-edit.ts";
import { ListingQrPanel } from "#templates/admin/listing-qr.tsx";
import { ListingEditPanel } from "#templates/admin/listings/edit-panel.tsx";
import { ListingImagesPanel } from "#templates/admin/listings/listing-images.tsx";
import { ListingAttributesPanel } from "#templates/admin/settings/attributes.tsx";
import { ListingQuestionsPanel } from "#templates/admin/settings/questions.tsx";
import { ListingStockPanel } from "#templates/admin/stock/item-listings.tsx";
import {
  getListingAndGroups,
  type LoadedListing,
} from "./listing-page-data.ts";
import { EMPTY_QR_VALUES, loadQrFormContext } from "./listing-qr.ts";
import { loadListingParentsSection } from "./listings-parents.ts";

/** The first view uses stored values without site defaults. A refusal and
 * the date assignment step both keep the complete draft. */
export const loadListingEditPanel = async (
  { listing }: LoadedListing,
  ctx: PageCtx,
  draft?: { form: FormParams; error?: string | undefined; card?: AssignCard },
): Promise<JSX.Element> => {
  // The framework resolved (and 404'd) the listing before this tab loads, so
  // the stored re-fetch the edit form needs always finds the row.
  const ctxData = requireValue(
    await getListingAndGroups(listing.id),
    `Missing listing ${listing.id}`,
  );
  const parents = await loadListingParentsSection(ctxData.listing);
  const submitted = draft?.form;
  reviewEdit(ctx.returnUrl, tables.listings, ctxData.listing);
  return ListingEditPanel({
    ...ctxData,
    assignUndatedDay: draft?.card,
    error: draft?.error,
    parents,
    selectedCategoryIds:
      submitted?.getNumberArray("categoryIds") ?? ctxData.selectedCategoryIds,
    selectedGroupIds:
      submitted?.getNumberArray("groupIds") ?? ctxData.selectedGroupIds,
    session: ctx.session,
    submitted,
  });
};

/** A tab section loader the entity-page framework invokes with the loaded
 *  listing (and a page context this panel ignores). */
type ListingPanelLoader = (entity: LoadedListing) => Promise<JSX.Element>;

/** Build the Images tab: the listing's chosen pictures in the shared picker
 *  field, with the save that replaces its links. */
export const loadListingImagesPanel: ListingPanelLoader = async ({
  listing,
}) => {
  const selected = await getImagesForItem("listing", listing.id);
  return ListingImagesPanel({
    action: `/admin/listing/${listing.id}/images`,
    reorder: IMAGE_ORDERS.listing.column(listing.id),
    selected: imageChoicesOf(selected),
  });
};

const listingChoicePanel =
  <Item>(
    choices: (id: number) => PagePart<{ options: Item[]; selected: number[] }>,
    render: (
      listing: LoadedListing["listing"],
      options: Item[],
      selected: Set<number>,
    ) => JSX.Element,
  ): ListingPanelLoader =>
  async ({ listing }) => {
    const { options, selected } = await readPart(choices(listing.id));
    return render(listing, options, new Set(selected));
  };

export const loadListingQuestionsPanel = listingChoicePanel(
  (id) =>
    choicePart({
      options: questionOptionsPart(),
      selected: listingQuestionIdsPart(id),
    }),
  (listing, allQuestions, assignedIds) =>
    ListingQuestionsPanel({ allQuestions, assignedIds, listing }),
);

export const loadListingAttributesPanel = listingChoicePanel(
  (id) => attributeChoicesPart("listing", id),
  (listing, attributes, selectedOptionIds) =>
    ListingAttributesPanel({ attributes, listing, selectedOptionIds }),
);

export const loadListingStockPanel: ListingPanelLoader = async ({ listing }) =>
  ListingStockPanel({
    ...(await listingStockData(listing.id)),
    listingId: listing.id,
  });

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
