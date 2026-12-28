import { listingActivityPart } from "#db/activity-log.ts";
import { choicePart } from "#db/choice-part.ts";
import type { PagePart } from "#db/fill-together.ts";
import { itemGallery } from "#db/images.ts";
import {
  listingQuestionIdsPart,
  questionOptionsPart,
} from "#db/questions/queries.ts";
import { listingStockPart } from "#db/stock/item-listings.ts";
import { panelPart, type TabPart } from "#features/admin/entity-pages.ts";
import { attributeChoicesPart } from "#features/attributes/db.ts";
import { ListingAttributesPanel } from "#features/attributes/templates.tsx";
import { keepParentDailyDatesChildrenCanServe } from "#features/public/booking-dates.ts";
import { ListingQuestionsPanel } from "#features/questions/admin-templates.tsx";
import { ListingStockPanel } from "#features/stock/item-listings.tsx";
import { getBookableStartDates } from "#shared/dates.ts";
import { imageChoicesOf } from "#shared/images/picker.ts";
import { itemLinkTargets } from "#shared/item-links/target.ts";
import { parseListingFields } from "#shared/listing-fields.ts";
import { IMAGE_ORDERS } from "#shared/ordered-lists.ts";
import { ActivityLogTable } from "#templates/admin/activity-log.tsx";
import { ListingQrPanel } from "#templates/admin/listing-qr.tsx";
import { ListingEditPanel } from "#templates/admin/listings/edit-panel.tsx";
import { ListingImagesPanel } from "#templates/admin/listings/listing-images.tsx";
import type { ListingEditPanelOptions } from "#templates/admin/listings/types.ts";
import type { ListingWithCount } from "#types";
import type { LoadedListing } from "./listing-page-data.ts";
import { EMPTY_QR_VALUES, qrFormParts } from "./listing-qr.ts";
import { listingEditPart } from "./listings-parents.ts";

/** The Edit tab uses stored values, batched in Stage 1. On a rejected save
 * re-render the submitted selections instead of the stored ones. */
export const listingEditPanel = (
  opts?: Pick<
    ListingEditPanelOptions,
    "assignUndatedDay" | "error" | "selectedCategoryIds" | "selectedGroupIds"
  >,
): TabPart<LoadedListing> =>
  panelPart(listingEditPart, (ctxData, _entity, ctx) =>
    ListingEditPanel({
      ...ctxData,
      ...(opts?.assignUndatedDay !== undefined
        ? { assignUndatedDay: opts.assignUndatedDay }
        : {}),
      ...(opts?.error !== undefined ? { error: opts.error } : {}),
      selectedCategoryIds:
        opts?.selectedCategoryIds !== undefined
          ? opts.selectedCategoryIds
          : ctxData.selectedCategoryIds,
      selectedGroupIds:
        opts?.selectedGroupIds !== undefined
          ? opts.selectedGroupIds
          : ctxData.selectedGroupIds,
      session: ctx.session,
    }),
  );

const listingPanel = <Data>(
  part: (id: number) => PagePart<Data>,
  render: (
    listing: ListingWithCount,
    data: Data,
  ) => JSX.Element | Promise<JSX.Element>,
): TabPart<LoadedListing> =>
  panelPart(part, (data, { listing }) => render(listing, data));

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
  (id) => listingActivityPart(id),
  (_listing, entries) => ActivityLogTable({ entries }),
);

export const listingQr = listingPanel(
  qrFormParts,
  async (listing, { holidays, questions, remaining }) =>
    ListingQrPanel({
      bookableDates:
        listing.listingType === "daily"
          ? await keepParentDailyDatesChildrenCanServe(
              listing,
              await getBookableStartDates(listing, holidays),
              holidays,
              remaining,
            )
          : [],
      canDirectCheckout:
        parseListingFields(listing.fields).length === 0 &&
        questions.length === 0,
      listing,
      values: { ...EMPTY_QR_VALUES, quantity: String(listing.minQuantity) },
    }),
);
