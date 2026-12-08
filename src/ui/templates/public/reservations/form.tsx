// effects: pure
/** JSX components for the ticket page: the header block (gallery, name,
 * description, date/location, attributes), the opt-in add-on selectors, the
 * promo-code field, and the full booking form body. */

import type { AttributeWithOptions } from "#db/attributes.ts";
import type { AddOnOption } from "#db/modifier-resolve.ts";
import type { QuestionWithAnswers } from "#db/question-types.ts";
import type { QuestionListingMap } from "#db/questions/queries.ts";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import { formatDatetimeLabel } from "#shared/dates.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import type { Field } from "#shared/forms/field.ts";
import { renderFields } from "#shared/forms/rendering.tsx";
import {
  savedFormValue,
  savedFormValueOrNull,
} from "#shared/forms/saved-data.ts";
import { renderMarkdown } from "#shared/markdown.ts";
import { Badge } from "#templates/components/badge.tsx";
import { ErrorNote } from "#templates/components/error.tsx";
import { renderListingAttributes } from "#templates/public/listing-attributes.ts";
import {
  PublicImageGallery,
  renderListingImage,
} from "#templates/public/shared.tsx";
import type { Image, ItemImageColumns, ListingWithCount } from "#types";
import {
  renderDateSelector,
  renderDayCountSelector,
  renderTermsAndCheckbox,
} from "./controls.ts";
import type { PageLine } from "./line-questions.tsx";
import { renderQuestions } from "./questions.tsx";
import type { BookingPrefill } from "./types.ts";

/** Header block shown above the form with listing/group details */
export const TicketPageHeader = ({
  headerName,
  headerDescription,
  headerImage,
  galleryImages,
  listingAttributes,
  singleListing,
  pastDays,
}: {
  headerName: string;
  headerDescription: string | null | undefined;
  headerImage: ItemImageColumns | null;
  galleryImages: readonly Image[];
  listingAttributes: AttributeWithOptions[] | undefined;
  singleListing: ListingWithCount | null;
  pastDays: number | null;
}): JSX.Element => (
  <>
    {/* The full CSS gallery when the header entity has images; otherwise the
        single header-image projection (a listing whose only picture is its
        stored `image_url` with no image_uses rows). */}
    {galleryImages.length > 0 ? (
      <PublicImageGallery images={galleryImages} />
    ) : (
      headerImage && <Raw html={renderListingImage(headerImage)} />
    )}
    <div class="prose">
      <h1>{headerName}</h1>
      {headerDescription && (
        <div class="description">
          <Raw html={renderMarkdown(headerDescription)} />
        </div>
      )}
      {singleListing?.date && (
        <p>
          <strong>{t("public.ticket.date_label")}</strong>{" "}
          {formatDatetimeLabel(singleListing.date)}
          {pastDays !== null && (
            <Badge variant="alert">
              {" "}
              {t("public.ticket.days_ago", { count: pastDays })}
            </Badge>
          )}
        </p>
      )}
      {singleListing?.location && (
        <p>
          <strong>{t("public.ticket.location_label")}</strong>{" "}
          {singleListing.location}
        </p>
      )}
      <Raw html={renderListingAttributes(listingAttributes)} />
    </div>
  </>
);

/** Opt-in add-on selectors: one quantity input per add-on, defaulting to 0
 * (not selected) and restored on validation error. */
const AddOnsFieldset = ({ addOns }: { addOns: AddOnOption[] }): JSX.Element => (
  <fieldset class="ticket-addons">
    <legend>{t("public.addons.heading")}</legend>
    {addOns.map((addOn) => {
      const field = `addon${addOn.id}`;
      return (
        <label class="addon-row">
          <span class="addon-name">
            {addOn.name} <span class="addon-price">({addOn.priceLabel})</span>
          </span>
          <input
            aria-label={`${addOn.name} — ${t("public.addons.quantity")}`}
            max={String(addOn.maxQuantity)}
            min="0"
            name={field}
            placeholder="0"
            type="number"
            value={savedFormValue(field)}
          />
        </label>
      );
    })}
  </fieldset>
);

/** Promo-code text input, shown when any active modifier is unlocked by a code.
 * A submitted value wins — even an empty one, so a buyer who cleared the box
 * does not get the URL code back on a validation re-render; a `?promo=` link
 * value fills the box only when nothing was submitted. */
const PromoCodeField = ({
  prefilled,
}: {
  prefilled: string | undefined;
}): JSX.Element => (
  <div class="promo-code">
    <label>
      {t("public.promo.heading")}
      <input
        name="promoCode"
        placeholder={t("public.promo.placeholder")}
        type="text"
        value={savedFormValueOrNull("promoCode") ?? prefilled ?? ""}
      />
    </label>
  </div>
);

/** Listing rows, grouped under a legend only when the buyer must choose among
 * several independent listings. */
const ListingRows = ({
  hideQuantity,
  isPackage,
  isSingleListing,
  listingRows,
}: {
  hideQuantity: boolean;
  isPackage: boolean;
  isSingleListing: boolean;
  listingRows: string;
}): JSX.Element => {
  if (hideQuantity || isSingleListing || isPackage) {
    return <Raw html={listingRows} />;
  }
  return (
    <fieldset class="ticket-listings">
      <legend>{t("public.multi.select_tickets")}</legend>
      <Raw html={listingRows} />
    </fieldset>
  );
};

/** Form body with fields, date selector, listing rows, questions, terms, and submit */
/* jscpd:ignore-start -- flat JSX prop destructuring */
export const TicketPageForm = ({
  slugs,
  actionUrl,
  cartConflicts,
  fields,
  hasDaily,
  durationDays,
  dates,
  hasCustomisable,
  dayCounts,
  dayCountPriceFor,
  listingRows,
  hideQuantity,
  isPackage,
  isSingleListing,
  questions,
  questionListingMap,
  answerLines,
  terms,
  prefill,
  addOns,
  promoCodesEnabled,
}: {
  /* jscpd:ignore-end */
  slugs: string[];
  actionUrl?: string | undefined;
  /** Why these items can't be booked together (empty when they can) — shown
   * above the form fields so the buyer isn't left guessing at empty
   * selectors. See `#shared/booking/cart-conflicts.ts`. */
  cartConflicts?: string[] | undefined;
  fields: Field[];
  hasDaily: boolean;
  durationDays: number;
  dates: string[] | undefined;
  hasCustomisable: boolean;
  dayCounts: number[];
  dayCountPriceFor?: ((days: number) => number | null) | undefined;
  listingRows: string;
  hideQuantity: boolean;
  isPackage: boolean;
  isSingleListing: boolean;
  questions: QuestionWithAnswers[] | undefined;
  questionListingMap: QuestionListingMap | undefined;
  /** The booked listings a question can ask once for each of. */
  answerLines: () => readonly PageLine[];
  terms: string | null | undefined;
  prefill?: BookingPrefill | undefined;
  addOns: AddOnOption[] | undefined;
  promoCodesEnabled: boolean | undefined;
}): JSX.Element => {
  const fieldValues: Record<string, string> = {};
  if (prefill?.name) fieldValues.name = prefill.name;
  return (
    <CsrfForm action={actionUrl ?? `/ticket/${slugs.join("+")}`}>
      {cartConflicts?.map((conflict) => (
        <ErrorNote>{conflict}</ErrorNote>
      ))}
      {prefill?.token && (
        <input name="qrToken" type="hidden" value={prefill.token} />
      )}
      <Raw html={renderFields(fields, fieldValues)} />
      {hasDaily && dates && (
        <Raw
          html={renderDateSelector(
            dates,
            savedFormValue("date") || prefill?.date || "",
            durationDays,
          )}
        />
      )}
      {hasCustomisable && (
        <Raw html={renderDayCountSelector(dayCounts, dayCountPriceFor)} />
      )}

      <ListingRows
        hideQuantity={hideQuantity}
        isPackage={isPackage}
        isSingleListing={isSingleListing}
        listingRows={listingRows}
      />

      {questions &&
        questions.length > 0 &&
        renderQuestions(questions, questionListingMap, answerLines)}
      {addOns && addOns.length > 0 && <AddOnsFieldset addOns={addOns} />}
      {promoCodesEnabled && <PromoCodeField prefilled={prefill?.promo} />}
      {terms && <Raw html={renderTermsAndCheckbox(terms)} />}
      {/* Continue is rendered first so it stays the form's default submit: an
          implicit submit (Enter in a text field) completes the booking, not the
          running total's /calculate action. */}
      <button type="submit">{t("common.continue")}</button>
      {!actionUrl && (
        <div class="running-total">
          <button
            data-running-total
            formaction={`/calculate/${slugs.join("+")}`}
            formnovalidate
            formtarget="_blank"
            type="submit"
          >
            {t("public.ticket.show_total")}
          </button>
          <output class="order-summary-output" data-running-total-output />
        </div>
      )}
    </CsrfForm>
  );
};
