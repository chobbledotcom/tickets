import { formatCountdown } from "#features/http/format.ts";
import { compact } from "#fp";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { formatCurrency } from "#shared/currency/index.ts";
import { formatDatetimeLabel } from "#shared/dates/index.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  CopyableInputRow,
  type CopyableInputRowSpec,
} from "#templates/admin/copyable-row.tsx";
import { buildAnswerSummaryRows } from "#templates/admin/detail-rows.tsx";
import {
  availablePublicUrl,
  PublicUrlRows,
  type PublicUrlRowsProps,
} from "#templates/admin/public-url-rows.tsx";
import type { AttendeeQuestionData } from "#templates/attendee-table/types.ts";
import {
  type KeyValueItem,
  KeyValueList,
  Panel,
  type StatItem,
} from "#templates/components/dashboard.tsx";
import { DetailTable } from "#templates/components/detail-table.tsx";
import {
  availableDayCounts,
  clampDurationDays,
  dayPriceFor,
  type ListingWithCount,
} from "#types";
import { formatBookableDays } from "./helpers.ts";

/** A formatted instant followed by its countdown, used on both the listing
 * date and the registration deadline. */
const withCountdown = (label: Child, at: string): JSX.Element => (
  <>
    {label}{" "}
    <small>
      <em>({formatCountdown(at)})</em>
    </small>
  </>
);

/** Format customisable day-count options and their prices. */
const customisableDaysValue = (listing: ListingWithCount): JSX.Element => {
  const counts = availableDayCounts(listing);
  return (
    <>
      {t("listings_table.visitors_choose_days", {
        max_days: clampDurationDays(listing.durationDays),
      })}{" "}
      {counts.length > 0 ? (
        <span>
          {counts
            .map(
              (count) =>
                `${count} ${t(
                  `listings_table.day_count_unit_${
                    count === 1 ? "singular" : "plural"
                  }`,
                )}: ${formatCurrency(
                  requireValue(
                    dayPriceFor(listing, count),
                    `Missing day price for ${count} days`,
                  ),
                )}`,
            )
            .join(", ")}
        </span>
      ) : (
        <em>{t("listings_table.no_day_prices_set")}</em>
      )}
    </>
  );
};

/** Headline price metric for the listing rail, with pay-more range as detail. */
export const listingPriceStat = (listing: ListingWithCount): StatItem => {
  const price =
    listing.unitPrice > 0
      ? formatCurrency(listing.unitPrice)
      : t("listings_table.free");
  const detail = listing.canPayMore
    ? listing.maxPrice > listing.unitPrice
      ? t("listings_table.pay_more_range", {
          max: formatCurrency(listing.maxPrice),
          min: price,
        })
      : t("listings_table.pay_more_enabled")
    : undefined;
  return {
    detail,
    label: t("listings_table.ticket_price"),
    value: price,
  };
};

/** Schedule items shown only on booked-by-the-day listings. */
const dailyScheduleItems = (listing: ListingWithCount): KeyValueItem[] => [
  {
    label: t("listings_table.bookable_days"),
    value: formatBookableDays(listing.bookableDays),
  },
  {
    label: t("listings_table.booking_window"),
    value: `${listing.minimumDaysBefore} ${t("listings_table.to")} ${
      listing.maximumDaysAfter === 0
        ? t("listings_table.unlimited")
        : listing.maximumDaysAfter
    } ${t("listings_table.days_from_today")}`,
  },
  {
    label: t("listings_table.booking_duration"),
    value: `${listing.durationDays} ${t("listings_table.day_count_with_parens")}`,
  },
];

/** Configuration metadata for the sticky rail's Listing details panel. */
export const listingDetailItems = (listing: ListingWithCount): KeyValueItem[] =>
  compact([
    listing.date
      ? {
          label: t("listings_table.listing_date"),
          value: (
            <span>
              {withCountdown(
                <a href={`/admin/calendar?date=${listing.date.slice(0, 10)}`}>
                  {formatDatetimeLabel(listing.date)}
                </a>,
                listing.date,
              )}
            </span>
          ),
        }
      : null,
    listing.location
      ? {
          label: t("listings_table.location"),
          value: listing.location,
        }
      : null,
    {
      label: t("listings_table.listing_type"),
      value:
        listing.listingType === "daily"
          ? t("listings_table.daily")
          : t("listings_table.standard"),
    },
    {
      label: t("listings_table.registration_closes"),
      value: listing.closesAt ? (
        <span>
          {withCountdown(
            formatDatetimeLabel(listing.closesAt),
            listing.closesAt,
          )}
        </span>
      ) : (
        <em>{t("listings_table.no_deadline")}</em>
      ),
    },
    ...(listing.listingType === "daily" ? dailyScheduleItems(listing) : []),
    listing.customisableDays
      ? {
          label: t("listings_table.customisable_days"),
          value: customisableDaysValue(listing),
        }
      : null,
    listing.monthsPerUnit > 0
      ? {
          label: t("listings_table.renewal"),
          value: `${listing.monthsPerUnit} ${t("listings_table.months_per_ticket")}`,
        }
      : null,
    listing.nonTransferable
      ? {
          label: t("listings_table.non_transferable"),
          value: t("listings_table.yes_id_verification_required"),
        }
      : null,
    listing.hidden
      ? {
          label: t("listings_table.hidden"),
          value: t("listings_table.yes_not_shown_in_public_list"),
        }
      : null,
  ]);

const buildListingCopyRows = (
  listing: ListingWithCount,
): CopyableInputRowSpec[] =>
  compact([
    listing.thankYouUrl
      ? {
          id: `thank-you-url-${listing.id}`,
          label: t("listings_table.thank_you_url"),
          value: listing.thankYouUrl,
        }
      : null,
    listing.webhookUrl
      ? {
          id: `webhook-url-${listing.id}`,
          label: t("listings_table.webhook_url"),
          value: listing.webhookUrl,
        }
      : null,
  ]);

/** The Public URL rows for this listing: live rows, or the note that explains
 * why its public page does not serve. */
const publicUrlRowsProps = (
  listing: ListingWithCount,
  publicPage: "available" | "child" | "inactive",
  allowedDomain: string,
): PublicUrlRowsProps => {
  if (publicPage !== "available") {
    return {
      kind: "unavailable",
      message:
        publicPage === "child"
          ? t("listings_table.child_share_suppressed")
          : t("listings_table.inactive_share_suppressed"),
    };
  }
  return availablePublicUrl(listing.id, listing.slug, allowedDomain);
};

/** Sharing, embed codes, and integration URLs grouped into one card. */
export const ListingSharePanel = ({
  allowedDomain,
  listing,
  publicPage,
}: {
  allowedDomain: string;
  listing: ListingWithCount;
  publicPage: "available" | "child" | "inactive";
}): JSX.Element => {
  const copyRows = buildListingCopyRows(listing);
  return (
    <Panel flush title={t("listings_table.sharing_heading")}>
      <DetailTable>
        <PublicUrlRows
          {...publicUrlRowsProps(listing, publicPage, allowedDomain)}
        />
        {copyRows.map(CopyableInputRow)}
      </DetailTable>
    </Panel>
  );
};

/** Custom-question answer counts as a dedicated card. Returns null when empty. */
export const ListingQuestionsPanel = ({
  questionData,
}: {
  questionData?: AttendeeQuestionData | undefined;
}): JSX.Element | null => {
  const rows = buildAnswerSummaryRows(questionData);
  if (rows.length === 0) return null;
  return (
    <Panel title={t("attendee_detail.answers")}>
      <KeyValueList
        items={rows.map((row) => ({ label: row.key, value: row.value }))}
      />
    </Panel>
  );
};
