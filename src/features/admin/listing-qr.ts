import { bookingError } from "#booking/form.ts";
import { belowMinError } from "#booking/min-refusal.ts";
import { t } from "#i18n";
import { defineAdminRoutes } from "#routes/admin/route-tables.ts";
import type { TypedRouteHandler } from "#routes/router.ts";

/**
 * Admin route for generating pre-filled booking QR codes for an listing.
 *
 * GET renders the form, POST validates input, signs a URL, and re-renders
 * the page with the generated QR beneath the form.
 *
 * GET /admin/listing/:id/qr.json returns a fresh token as JSON so the page
 * can refresh the QR client-side (every minute) without a full reload.
 */

import { childGroupRemainingPart } from "#db/attendees/capacity/groups.ts";
import {
  type FillableRead,
  knownPart,
  type PagePart,
  readPage,
  readPart,
} from "#db/fill-together.ts";
import { activeHolidaysPart } from "#db/holidays.ts";
import { listingChildren } from "#db/listing-parents.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { withEntityLoader } from "#routes/admin/entity-handlers.ts";
import { formPolicyFor, pageGuardFor } from "#routes/auth.ts";
import { keepParentDailyDatesChildrenCanServe } from "#routes/public/booking-dates.ts";
import { standalonePageServes } from "#routes/public/page-listings.ts";
import {
  htmlResponse,
  jsonResponse,
  notFoundResponse,
} from "#routes/response.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import {
  createAuthedFormRoute,
  type FormValidator,
} from "#shared/app-forms.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { getBookableStartDates } from "#shared/dates.ts";
import { FormParams } from "#shared/form-data.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import {
  directCheckoutPart,
  generateQrSvg,
  listingSupportsDirectCheckout,
} from "#shared/qr.ts";
import { buildQrBookPayload, signQrBookToken } from "#shared/qr-token.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  parseOptionalMinorUnits,
  validatePrice,
} from "#shared/validation/money.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";
import {
  type AdminListingQrResult,
  type AdminListingQrValues,
  adminListingQrPage,
} from "#templates/admin/listing-qr.tsx";
import {
  checkUnlessBlank,
  validateName,
} from "#templates/fields/validators.ts";
import type { AdminSession, ListingWithCount } from "#types";
import { loadListingOr } from "./load-listing.ts";

export const EMPTY_QR_VALUES: AdminListingQrValues = {
  customerName: "",
  date: "",
  quantity: "1",
  value: "",
};

/** Defer child capacity until the tab passes the public page check. */
const loadQrOptions = async <Checkout>(
  listing: ListingWithCount,
  checkout: PagePart<Checkout>,
  prime: readonly FillableRead[],
) => {
  if (listing.listingType !== "daily") {
    return {
      bookableDates: () => [],
      canDirectCheckout: await readPart(checkout, prime),
    };
  }
  const { canDirectCheckout, holidays, remaining } =
    await listingChildren.withLinks([listing.id], (links) =>
      readPage(
        {
          canDirectCheckout: checkout,
          holidays: activeHolidaysPart(),
          remaining: childGroupRemainingPart(listing.id),
        },
        [...prime, ...links],
      ),
    );
  const bookableDates = () =>
    keepParentDailyDatesChildrenCanServe(
      listing,
      getBookableStartDates(listing, holidays),
      holidays,
      remaining,
    );
  return { bookableDates, canDirectCheckout };
};

export const loadQrFormContext = (
  listing: ListingWithCount,
  prime: readonly FillableRead[],
) => loadQrOptions(listing, directCheckoutPart(listing), prime);

/** Token validation needs the dates but not the checkout message. */
const loadBookableDates = async (listing: ListingWithCount) => {
  const options = await loadQrOptions(listing, knownPart(undefined), []);
  return options.bookableDates();
};

const withListing = withEntityLoader(getListingWithCount);

/** Run `fn` only when `listing` has a standalone booking entry point. A child
 * without its own page cannot use a standalone booking QR. An inactive
 * listing's page is switched off, so the QR encodes a 404. */
const unlessChild = async (
  listing: ListingWithCount,
  fn: () => Promise<Response>,
): Promise<Response> =>
  (await standalonePageServes(listing)) ? fn() : notFoundResponse();

/** A listing with its child-constrained bookable date set. The QR validator
 * needs this context, so a submitted date is checked against the same dates
 * the form offers. */
type QrContext = { listing: ListingWithCount; bookableDates: string[] };

/** Load a listing and its child-constrained bookable dates, or null when the
 * listing is missing. */
const loadQrContext = (id: number): Promise<QrContext | null> =>
  loadListingOr(id, async (listing) => ({
    bookableDates: await loadBookableDates(listing),
    listing,
  }));

/** The result and any error show the same dates that the form checked. */
const renderPage = (
  context: QrContext,
  session: AdminSession,
  values: AdminListingQrValues,
  extras: { error?: string; result?: AdminListingQrResult },
): Promise<Response> =>
  withListing(context.listing.id)((listing) =>
    unlessChild(listing, async () => {
      const canDirectCheckout = await listingSupportsDirectCheckout(listing);
      return htmlResponse(
        adminListingQrPage({
          bookableDates: context.bookableDates,
          canDirectCheckout,
          listing,
          session,
          values,
          ...extras,
        }),
      );
    }),
  );

const extractRawValues = (form: FormParams): AdminListingQrValues => ({
  customerName: form.getString("customerName").trim(),
  date: form.getString("date").trim(),
  quantity: form.getString("quantity").trim() || "1",
  value: form.getString("value").trim(),
});

const getPriceBounds = (
  listing: ListingWithCount,
): { minPrice: number; maxPrice: number } => ({
  maxPrice: listing.canPayMore ? listing.maxPrice : Number.MAX_SAFE_INTEGER,
  minPrice: listing.canPayMore ? listing.unitPrice : 0,
});

/**
 * Build a form validator for the QR form. It uses listing config for range
 * checks. `bookableDates` is the child-constrained date set the form offers:
 * a daily listing's submitted date must be one of them. An admin cannot sign
 * a QR for a date a required child cannot serve by posting a raw date past
 * the dropdown. The scanned booking form rejects such a date.
 */
/** The error for a daily listing's submitted date, or null when it is allowed.
 * A valid date is required, and it is one of the child-constrained
 * `bookableDates` the form offers. This is a no-op for a non-daily listing
 * (which has no date control). */
const qrDateError = (
  listing: ListingWithCount,
  date: string,
  bookableDates: readonly string[],
): string | null => {
  if (listing.listingType !== "daily") return null;
  if (!date) return "Date is required for daily listings";
  return bookableDates.includes(date) ? null : "Please select a valid date";
};

/** The error for a supplied price against the listing's min/max bounds, or
 * null. */
const qrPriceError = (
  listing: ListingWithCount,
  value: string,
): string | null => {
  const { minPrice, maxPrice } = getPriceBounds(listing);
  const priceResult = validatePrice(value, minPrice, maxPrice);
  return priceResult.ok ? null : priceResult.error;
};

const createQrFormValidator = (
  listing: ListingWithCount,
  bookableDates: readonly string[],
): FormValidator<AdminListingQrValues> => ({
  validate: (form) => {
    const values = extractRawValues(form);

    const quantity = parsePositiveInt(values.quantity);
    if (quantity === null) {
      return { error: t("listing_qr.quantity_at_least_one"), valid: false };
    }
    // The token pre-selects the buyer's quantity control, which offers none
    // or the minimum upward. A below-minimum prefill lands on 0.
    const belowMinimum = belowMinError(
      quantity,
      listing.minQuantity,
      bookingError.belowMinimumQuantity(listing.minQuantity),
    );
    if (belowMinimum) return { error: belowMinimum, valid: false };
    if (quantity > listing.maxQuantity) {
      return {
        error: bookingError.aboveMaximumQuantity(listing.maxQuantity),
        valid: false,
      };
    }

    // The signed name pre-fills a booking or rides direct-checkout metadata.
    // It answers to the same contact-name rule the booking form runs. An
    // unchecked name only fails later, at the buyer's form or at Square.
    const nameError = validateName(values.customerName);
    if (nameError) return { error: nameError, valid: false };

    const error =
      checkUnlessBlank(bindFirst(qrPriceError)(listing), values.value) ??
      qrDateError(listing, values.date, bookableDates);
    return error ? { error, valid: false } : { valid: true, values };
  },
});

type ParsedValues = {
  name?: string | undefined;
  value?: number | undefined;
  quantity: number;
  date?: string | undefined;
};

/** Parse validated string values into the typed shape needed for token signing */
const parsedFromValues = (values: AdminListingQrValues): ParsedValues => ({
  date: values.date || undefined,
  name: values.customerName || undefined,
  quantity: requireValue(
    parsePositiveInt(values.quantity),
    "Validated QR quantity missing",
  ),
  value: parseOptionalMinorUnits(values.value) ?? undefined,
});

/** Build the absolute URL the QR encodes */
const buildQrUrl = (slug: string, token: string): string => {
  const domain = getEffectiveDomain();
  return `https://${domain}/ticket/${slug}/qr-book?t=${encodeURIComponent(
    token,
  )}`;
};

/** Sign a fresh token for the given listing and render its QR SVG */
const signAndRenderQr = async (
  listing: ListingWithCount,
  parsed: ParsedValues,
): Promise<AdminListingQrResult> => {
  /* jscpd:ignore-start -- conditional optional-field spread literal */
  const payload = buildQrBookPayload({
    quantity: parsed.quantity,
    ...(parsed.name !== undefined ? { name: parsed.name } : {}),
    ...(parsed.value !== undefined ? { value: parsed.value } : {}),
    ...(parsed.date !== undefined ? { date: parsed.date } : {}),
  });
  /* jscpd:ignore-end */
  const token = await signQrBookToken(listing.slug, payload);
  const url = buildQrUrl(listing.slug, token);
  const svg = await generateQrSvg(url);
  return { svg, url };
};

/** Process a validated QR form submission and render the result panel */
const generateAndRender = (
  context: QrContext,
  session: AdminSession,
  values: AdminListingQrValues,
): Promise<Response> =>
  unlessChild(context.listing, async () => {
    const parsed = parsedFromValues(values);
    const result = await signAndRenderQr(context.listing, parsed);
    return renderPage(context, session, values, { result });
  });

/** POST /admin/listing/:id/qr */
const handlePost = createAuthedFormRoute<
  AdminListingQrValues,
  { id: number },
  QrContext
>({
  auth: formPolicyFor(adminDestinationAt("/admin/listing/:id/qr")),
  form: ({ bookableDates, listing }) =>
    createQrFormValidator(listing, bookableDates),
  loadContext: ({ id }) => loadQrContext(id),
  onInvalid: ({ context, error, form, session }) =>
    renderPage(context, session, extractRawValues(form), { error }),
  onValid: ({ context, session, values }) =>
    generateAndRender(context, session, values),
});

/**
 * GET /admin/listing/:id/qr.json
 *
 * Used by the admin page's client-side auto-refresh. It reads the current
 * form values and calls this endpoint. It swaps the rendered QR every minute
 * so stale links become obvious to any admin watching the screen.
 */
const handleJsonGet: TypedRouteHandler<"GET /admin/listing/:id/qr.json"> = (
  request,
  { id },
) =>
  pageGuardFor(adminDestinationAt("/admin/listing/:id/qr.json"))(request, () =>
    withListing(id)((listing) =>
      unlessChild(listing, async () => {
        const form = new FormParams(new URL(request.url).searchParams);
        const bookableDates = await loadBookableDates(listing);
        const result = createQrFormValidator(listing, bookableDates).validate(
          form,
        );
        if (!result.valid) {
          return jsonResponse({ error: result.error, ok: false }, 400);
        }
        const qrResult = await signAndRenderQr(
          listing,
          parsedFromValues(result.values),
        );
        return jsonResponse({ ok: true, ...qrResult });
      }),
    ),
  );

/** Exported admin routes for the QR generator. The GET form is the listing
 * entity page's QR tab now. The POST (result render) and the qr.json
 * refresh stay here. */
export const adminHandlers = defineAdminRoutes({
  "GET /admin/listing/:id/qr.json": handleJsonGet,
  "POST /admin/listing/:id/qr": handlePost,
});
