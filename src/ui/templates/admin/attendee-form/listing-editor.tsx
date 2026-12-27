import {
  bookingSnapshot,
  reviewForDisplay,
} from "#db/attendees/booking-review.ts";
import {
  LINE_EXPECTED_END_PREFIX,
  LINE_EXPECTED_ID_PREFIX,
  LINE_EXPECTED_QTY_PREFIX,
  LINE_EXPECTED_START_PREFIX,
  LINE_KEY_PREFIX,
  LINE_LISTING_PREFIX,
  LINE_PACKAGE_PREFIX,
  NO_QUANTITY_PREFIX,
  PRICE_PREFIX,
  QTY_PREFIX,
} from "#features/admin/attendee-form-lines.ts";
import {
  type AttendeeFormLine,
  isPaymentLockedLine,
  isRetainedLine,
  type LineFault,
} from "#features/admin/attendee-form-model.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import { toMajorUnits } from "#shared/currency.ts";
import { formatDateRangeLabel } from "#shared/date-labels.ts";
import { hiddenInputs } from "#shared/forms/hidden-inputs.tsx";
import { requireValue } from "#shared/required-value.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { adminListingLink } from "#templates/admin/admin-page.tsx";
import {
  BookingStatusBadges,
  InactiveNote,
} from "#templates/admin/attendee-detail.tsx";
import type {
  AttendeeFormProps,
  AttendeeFormTemplateData,
} from "#templates/admin/attendee-form/types.ts";
import { ErrorAlert } from "#templates/components/error.tsx";
import { PriceInput } from "#templates/components/price-input.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import type { ListingWithCount } from "#types";

/** The booking path shown beside a listing when it is not a standalone row. */
const pathLabel = (
  line: AttendeeFormLine,
  data: AttendeeFormTemplateData,
): string | null => {
  if (line.packageGroupId > 0) {
    const name = data.packageNamesById.get(line.packageGroupId);
    return name === undefined
      ? t("attendee_form.path_missing_package", { id: line.packageGroupId })
      : t("attendee_form.path_via_package", { name });
  }
  if (line.parentListingId > 0) {
    return t("attendee_form.path_addon_under", {
      name:
        data.parentNamesById.get(line.parentListingId) ??
        String(line.parentListingId),
    });
  }
  return null;
};

const lineRowClass = (line: AttendeeFormLine, booked: boolean): string => {
  if (booked) return "attendee-line";
  return line.packageGroupId > 0
    ? "attendee-line attendee-line-package-blank"
    : "attendee-line attendee-line-empty";
};

/** One row's cell: the line, the shared template data, and the row's index. */
type ListingCell = (
  line: AttendeeFormLine,
  data: AttendeeFormTemplateData,
  index: number,
) => JSX.Element;

const lineListing = (line: AttendeeFormLine): ListingWithCount =>
  requireValue(
    line.listing,
    `Missing listing for attendee line ${line.listingId}`,
  );

/** A cell that reads the row's listing: the factory hands the cell the line's
 *  listing, so the body starts from the listing it renders. */
const listingCell =
  (
    render: (
      listing: ListingWithCount,
      line: AttendeeFormLine,
      data: AttendeeFormTemplateData,
      index: number,
    ) => JSX.Element,
  ): ListingCell =>
  (line, data, index) =>
    render(lineListing(line), line, data, index);

const listingNameCell = listingCell((listing, line, data) => {
  const label = pathLabel(line, data);
  return (
    <>
      {adminListingLink(listing)}
      {label ? <span class="muted small booking-path"> {label}</span> : null}
      <InactiveNote active={listing.active} />
      {BookingStatusBadges({
        checkedIn: line.existingBooking?.checked_in ?? 0,
        quantity: line.existingBooking?.quantity ?? 0,
        refunded: Boolean(line.existingBooking?.refunded),
      })}
    </>
  );
});

const listingDatesCell = listingCell((listing) => (
  <span class="muted small">
    {listing.listingType === "daily"
      ? t("attendee_form.shared_dates")
      : t("attendee_form.fixed_date")}
  </span>
));

const displayReview = (line: AttendeeFormLine) =>
  reviewForDisplay(
    line.reviewed ?? null,
    line.existingBooking === null
      ? null
      : bookingSnapshot(line.existingBooking),
  );

const isVisibleByDefault = (line: AttendeeFormLine): boolean =>
  isRetainedLine(line) || Boolean(line.existingBooking) || line.fault !== null;

const listingQuantityCell = listingCell((listing, line, _data, index) => {
  const paymentLocked = isPaymentLockedLine(line);
  const review = displayReview(line);
  return (
    <>
      <input
        aria-label={t("attendee_form.qty_aria", { title: listing.name })}
        class="line-qty"
        max={listing.maxQuantity}
        min="0"
        name={`${QTY_PREFIX}${index}`}
        type="number"
        value={line.quantity === null ? "0" : String(line.quantity)}
      />
      <label class="small">
        <input
          checked={line.noQuantity}
          class="no-quantity-toggle"
          disabled={paymentLocked}
          name={`${NO_QUANTITY_PREFIX}${index}`}
          title={
            paymentLocked ? t("attendee_form.paid_no_quantity_line") : undefined
          }
          type="checkbox"
          value="1"
        />
        {t("attendee_form.no_quantity")}
      </label>
      <input
        name={`${LINE_LISTING_PREFIX}${index}`}
        type="hidden"
        value={String(line.listingId)}
      />
      <input
        name={`${LINE_KEY_PREFIX}${index}`}
        type="hidden"
        value={line.key}
      />
      {review === null
        ? null
        : hiddenInputs([
            [`${LINE_EXPECTED_ID_PREFIX}${index}`, String(review.id)],
            [`${LINE_EXPECTED_START_PREFIX}${index}`, review.startAt ?? ""],
            [`${LINE_EXPECTED_QTY_PREFIX}${index}`, String(review.quantity)],
            [`${LINE_EXPECTED_END_PREFIX}${index}`, review.endAt ?? ""],
          ])}
      {line.packageGroupId > 0 ? (
        <input
          name={`${LINE_PACKAGE_PREFIX}${index}`}
          type="hidden"
          value={String(line.packageGroupId)}
        />
      ) : null}
    </>
  );
});

const LINE_FAULT_KEYS = {
  price_invalid: "attendee_form.price_invalid",
  price_without_quantity: "attendee_form.price_without_quantity",
  qty_max: "attendee_form.qty_max",
} as const;

const lineFaultText = (fault: LineFault): string =>
  fault.code === "conflict"
    ? fault.message
    : t(
        LINE_FAULT_KEYS[fault.code],
        fault.code === "qty_max" ? { max: fault.max } : undefined,
      );

const listingNoticesCell = (
  line: AttendeeFormLine,
  data: AttendeeFormTemplateData,
): JSX.Element => {
  const reviewed = displayReview(line);
  return (
    <>
      {reviewed?.startAt ? (
        <div class="muted small">
          {formatDateRangeLabel(reviewed.startAt, reviewed.endAt)}
        </div>
      ) : null}
      {line.fault ? <ErrorAlert>{lineFaultText(line.fault)}</ErrorAlert> : null}
      {(data.lineWarnings.get(line.listingId) ?? []).map((warning) => (
        <div class="warning small" role="alert">
          {warning}
        </div>
      ))}
    </>
  );
};

/** The usual per-unit price of a row: its package path's, or the listing's. */
const usualPrice = (line: AttendeeFormLine): number =>
  line.packagePrice ?? lineListing(line).unitPrice;

/** The create form's agreed-price box, in major units. Blank applies the
 *  row's usual price, so the placeholder names it. */
const listingPriceCell = listingCell((listing, line, _data, index) => (
  <PriceInput
    ariaLabel={t("attendee_form.price_aria", { title: listing.name })}
    className="line-price"
    min="0"
    name={`${PRICE_PREFIX}${index}`}
    placeholder={toMajorUnits(usualPrice(line))}
    title={t("attendee_form.price_hint")}
    value={line.priceRaw}
  />
));

type EditorColumn = TableColumn<AttendeeFormLine, AttendeeFormTemplateData>;

const nameColumn: EditorColumn = translatedTableColumn(
  "terms.listing",
  listingNameCell,
);
const datesColumn: EditorColumn = translatedTableColumn(
  "attendee_form.col_dates",
  listingDatesCell,
);
const quantityColumn: EditorColumn = translatedTableColumn(
  "attendee_form.col_qty",
  listingQuantityCell,
  { className: "attendee-line-qty" },
);
const priceColumn: EditorColumn = translatedTableColumn(
  "attendee_form.col_price",
  listingPriceCell,
  { className: "attendee-line-price" },
);
const noticesColumn: EditorColumn = {
  cell: listingNoticesCell,
  header: "",
};

/** The editor's columns. The Dates column shows only when a daily listing is
 *  in play, and the agreed-price box only on the create form. */
const editorTable = (data: AttendeeFormTemplateData) =>
  defineTable(
    compact([
      nameColumn,
      data.hasDailyListings ? datesColumn : null,
      quantityColumn,
      data.mode === "create" ? priceColumn : null,
      noticesColumn,
    ]),
  );

/** The row attributes: its class, and on the create form the facts that the
 *  running total reads. */
const editorRowAttrs = (
  line: AttendeeFormLine,
  data: AttendeeFormTemplateData,
) => ({
  class: lineRowClass(line, isVisibleByDefault(line)),
  ...(data.mode === "create"
    ? {
        "data-listing-id": String(line.listingId),
        "data-usual-price": String(usualPrice(line)),
      }
    : {}),
});

/** The create form's running total. It stays hidden until the script in
 *  `client/admin/attendee-total.ts` fills it in. */
const RunningTotal = ({ data }: AttendeeFormProps): JSX.Element | null =>
  data.mode === "create" ? (
    <p
      class="attendee-total"
      data-attendee-total
      data-currency={data.currency}
      data-tax-policy={JSON.stringify(data.taxPolicy)}
      hidden
    >
      {t("attendee_form.running_total")} <output />
    </p>
  ) : null;

/** The fixed listing editor with one quantity box per booking path. */
export const ListingEditor = ({ data }: AttendeeFormProps): JSX.Element => {
  const hasBookedLines = data.parsed.lines.some(isVisibleByDefault);
  const hasPackagePathLines = data.parsed.lines.some(
    (line) => !isVisibleByDefault(line) && line.packageGroupId > 0,
  );
  return (
    <div
      class={
        hasBookedLines ? "listing-editor" : "listing-editor show-all-listings"
      }
    >
      {hasBookedLines && (
        <label class="show-all">
          <input class="show-all-toggle" type="checkbox" />
          {t("attendee_form.show_all_listings")}
        </label>
      )}
      {hasPackagePathLines && (
        <label class="show-all">
          <input class="package-paths-toggle" type="checkbox" />
          {t("attendee_form.show_package_paths")}
        </label>
      )}
      {renderTable(editorTable(data), data.parsed.lines, {
        context: data,
        rowAttrs: editorRowAttrs,
        tableClass: "line-editor",
      })}
      <RunningTotal data={data} />
    </div>
  );
};
