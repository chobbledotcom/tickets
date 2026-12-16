/**
 * The intermediate step a switch to booked-by-the-day serves while the
 * listing holds undated bookings, and the plan that completes the switch.
 *
 * A booking made while the listing was standard carries no day. The per-day
 * count of a daily listing reads none of those rows. So the bare switch
 * reopens a full listing. Instead of saving, the edit POST serves the edit
 * page with an assign card. The card names the bookings without a day and
 * offers one date to move them all to. Saving with a date moves them (under
 * the shared capacity guard) and completes the switch in one transaction.
 * Leaving the page saves nothing.
 */

import { buildListingCapCondition } from "#db/capacity.ts";
import { queryAllPrimary, resultRows, withTransaction } from "#db/client.ts";
import { holidays } from "#db/holidays.ts";
import {
  type AssignPlan,
  undatedBookingsForListing,
  wouldBeStaySpanDays,
} from "#db/listings/daily-switch.ts";
import { records, rowValuesOf } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlCommas, sqlName } from "#db/sql.ts";
import {
  listingActiveAllocationsProbe,
  stockGuardMessage,
} from "#db/stock/allocations/guards.ts";
import { t } from "#i18n";
import type { AuthSession } from "#routes/auth.ts";
import { getBookableStartDates } from "#shared/dates.ts";
import type { FormParams } from "#shared/form-data.ts";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { requireValue } from "#shared/required-value.ts";
import { ASSIGN_UNDATED_FIELD } from "#templates/admin/listings/assign-day-card.tsx";
import type { ListingFormView } from "#templates/fields/listing.ts";
import type { ListingWithCount } from "#types";
import { listingPage } from "./listing-page.ts";
import { loadListingEditPanel } from "./listing-page-management-panels.ts";
import { buildUpdateListingResource } from "./listings-form.ts";

/** What the assign card shows: the warning's count, the dates offered, and
 * the date already chosen on a re-render. It also records whether any date
 * can hold the bookings at all. */
export interface AssignCard {
  chosen: string;
  /** How many bookings have no day — the rows, not the places they hold. */
  count: number;
  dates: string[];
  noDates: boolean;
  noneFits: boolean;
}

/** The switch page's pending state. It holds the card and the organiser's
 * submitted form values. The re-rendered form then still carries the switch —
 * and every other change — it was saved from. Without them the confirm save
 * writes the stored values back and quietly drops the switch. */
export interface AssignPageContext {
  card: AssignCard;
  submittedValues: Record<string, string>;
}

/** What the edit POST does with a switch the listing cannot make yet. */
export type SwitchStep =
  | {
      kind: "assign";
      page: AssignPageContext;
      plan: AssignPlan;
    }
  | { kind: "invalid"; error: string }
  | { kind: "none" }
  | { kind: "page"; error?: string; page: AssignPageContext; status: number };

/** The bookable start dates the switched listing can offer. They read the
 * stored row's calendar under the new fields. The submitted values stand in
 * for anything the submission left out. */
export const wouldBeStartDates = async (
  stored: ListingWithCount,
  input: ListingInput,
): Promise<string[]> =>
  getBookableStartDates(
    /* jscpd:ignore-start -- flat fallback field merge */
    {
      ...stored,
      bookableDays: input.bookableDays ?? stored.bookableDays,
      customisableDays: input.customisableDays ?? stored.customisableDays,
      durationDays: input.durationDays ?? stored.durationDays,
      maximumDaysAfter: input.maximumDaysAfter ?? stored.maximumDaysAfter,
      minimumDaysBefore: input.minimumDaysBefore ?? stored.minimumDaysBefore,
    },
    /* jscpd:ignore-end */
    await holidays.getAll(),
  );

/** The probe always rolls its transaction back. This error carries the
 * verdicts out. */
class AssignProbe extends Error {
  constructor(readonly fits: boolean[]) {
    super("the assign probe always rolls back");
  }
}

/** One SELECT asks the listing's own per-day cap about every offered date.
 * It answers whether the undated demand can land there. Group caps are the
 * move's business: the confirmed save writes the submission's memberships
 * before the move's full capacity condition reads them. */
const dateVerdictsStatement = (
  listingId: number,
  quantity: number,
  dates: readonly string[],
  durationDays: number,
): SqlStatement =>
  sql`SELECT ${sqlCommas(
    dates.map(
      (date, index) =>
        sql`(${buildListingCapCondition({
          date,
          durationDays,
          listingId,
          quantity,
        })}) AS ${sqlName(`ok${index}`)}`,
    ),
  )}`;

/** Judge each offered date against the listing row the save writes, with
 * the production per-day cap SQL. The row write runs inside a transaction
 * that always rolls back, so the probe can never leave a trace. */
export const probeAssignDates = async (
  stored: ListingWithCount,
  wouldBe: ListingInput,
  dates: readonly string[],
  quantity: number,
  durationDays: number,
): Promise<boolean[]> => {
  try {
    return await withTransaction(async (tx) => {
      await tx.execute(
        await records.listings.updateStatement(
          stored.id,
          rowValuesOf(tables.listings, wouldBe),
        ),
      );
      const results = await tx.batch([
        dateVerdictsStatement(stored.id, quantity, dates, durationDays),
      ]);
      const result = requireValue(
        results[0],
        "Assign probe batch returned no result",
      );
      const row = requireValue(
        resultRows<Record<string, number>>(result)[0],
        "Assign probe returned no row",
      );
      throw new AssignProbe(dates.map((_, index) => row[`ok${index}`] === 1));
    });
  } catch (error) {
    if (error instanceof AssignProbe) return error.fits;
    throw error;
  }
};

const resolveSwitchChoice = (
  chosen: string,
  hasChoice: boolean,
  dates: readonly string[],
  fits: readonly boolean[],
  page: AssignPageContext,
  summary: {
    readonly bookings: number;
    readonly name: string;
    readonly places: number;
  },
): SwitchStep => {
  if (chosen === "") {
    return {
      kind: "page",
      page,
      status: 200,
      ...(hasChoice
        ? { error: t("listings_table.switch_daily_undated_pick_error") }
        : {}),
    };
  }
  if (!dates.includes(chosen)) {
    return {
      error: t("listings_table.switch_daily_undated_pick_error"),
      kind: "page",
      page,
      status: 400,
    };
  }
  if (!fits[dates.indexOf(chosen)]) {
    return {
      error: t("listings_table.switch_daily_undated_refused", {
        count: summary.places,
        date: chosen,
        name: summary.name,
      }),
      kind: "page",
      page,
      status: 400,
    };
  }
  return {
    kind: "assign",
    page,
    plan: { count: summary.bookings, date: chosen },
  };
};

/** Read the switch step an edit POST must take. Save straight through when
 * the switch touches no undated booking. Otherwise serve the assign card, or
 * carry the confirmed move into the save. */
export const planListingTypeSwitch = async (
  stored: ListingWithCount,
  form: FormParams,
  view: ListingFormView,
): Promise<SwitchStep> => {
  if (form.getString("listingType") !== "daily") return { kind: "none" };
  if (stored.listingType === "daily") return { kind: "none" };
  const rows = await undatedBookingsForListing(stored.id);
  if (rows.length === 0) return { kind: "none" };
  // Tell the operator right away instead of asking them to pick a move date
  // that the transactional stock guard will refuse on save.
  if (
    (await queryAllPrimary(listingActiveAllocationsProbe(stored.id))).length > 0
  ) {
    return {
      error: stockGuardMessage(t("error.listing_date_has_stock_allocations")),
      kind: "invalid",
    };
  }

  // Two counts with two jobs: the bookings the card and the notices name,
  // and the places whose room the move asks for.
  const bookings = rows.length;
  const places = rows.reduce((total, row) => total + row.quantity, 0);
  const chosen = form.getString(ASSIGN_UNDATED_FIELD);

  const parsed = await buildUpdateListingResource(stored, view).parseInput(
    form,
  );
  if (!parsed.ok) return { error: parsed.error, kind: "invalid" };
  const wouldBe = parsed.value;

  const dates = await wouldBeStartDates(stored, wouldBe);
  const fits =
    dates.length > 0
      ? await probeAssignDates(
          stored,
          wouldBe,
          dates,
          places,
          wouldBeStaySpanDays(wouldBe),
        )
      : [];

  const page: AssignPageContext = {
    card: {
      chosen,
      count: bookings,
      dates,
      noDates: dates.length === 0,
      // Said plainly the moment the page opens: no offered date can hold the
      // bookings, so picking one cannot succeed.
      noneFits: fits.length > 0 && fits.every((fit) => !fit),
    },
    // The organiser's submitted values, so the confirm save still carries the
    // switch (and every other change) it was saved from.
    submittedValues: form.toRenderValues(),
  };

  return resolveSwitchChoice(
    chosen,
    form.has(ASSIGN_UNDATED_FIELD),
    dates,
    fits,
    page,
    { bookings, name: wouldBe.name, places },
  );
};

/** Serve the edit page as the switch's intermediate step. The full form
 * carries the organiser's submitted values, not the stored row. The assign
 * card sits in front of the form, and a refusal sits above the card. */
export const renderListingSwitchAssignPage = async (
  stored: ListingWithCount,
  session: AuthSession,
  form: FormParams,
  page: AssignPageContext,
  error: string | undefined,
  status: number,
): Promise<Response> =>
  listingPage.renderPage(session, stored.id, "edit", {
    panel: (entity, ctx) =>
      loadListingEditPanel(
        entity,
        ctx,
        error,
        form.getNumberArray("groupIds"),
        page,
        form.getNumberArray("categoryIds"),
      ),
    status,
  });
