/** Each group tab reads only the fields that it shows. */

import { listingMoneyTotals } from "#accounting/listing-money-totals.ts";
import { emptyRange } from "#accounting/range.ts";
import { linePair } from "#booking/ticket-moves.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { getPairBookings } from "#db/attendees/ticket-lines.ts";
import { categoryGroupLinks, getAdminCategories } from "#db/categories.ts";
import { pageRows, readPage } from "#db/fill-together.ts";
import { getGroupOverviewRows } from "#db/groups/candidates.ts";
import {
  getGroupPackagePricesByGroupIds,
  getListingsByGroupId,
  groupListingsPart,
  groupPackagePriceRows,
} from "#db/groups.ts";
import { getGroupDayPrices, groupDayPricesPart } from "#db/listing-prices.ts";
import { getAttendeesByListingIds } from "#db/listings/attendees.ts";
import {
  type AttendeeQuestionData,
  answeredQuestionData,
  getAttendeeAnswersBatch,
} from "#db/questions/attendee-answers/reads.ts";
import { getQuestionsWithListingIds } from "#db/questions/queries.ts";
import { settingsRead } from "#db/settings/read.ts";
import { requiredMapValue, unique } from "#fp";
import {
  buyerSeesMember,
  groupBookable,
} from "#routes/public/group-liveness.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { sortListings } from "#shared/sort-listings.ts";
import { GroupAttendeesPanel } from "#templates/admin/groups/attendees.tsx";
import {
  GroupEditPanel,
  type PackageMemberValues,
} from "#templates/admin/groups/form.tsx";
import { GroupOverviewPanel } from "#templates/admin/groups/overview.tsx";
import { type Group, isPaidListing, type ListingWithCount } from "#types";
import { loadItemImagesPanel } from "./item-images.ts";

/** A free member can have a positive package price. Keep those rows for the
 * package capacity check, which also needs each member's quantity. */
const groupPricing = async (group: Group, listings: ListingWithCount[]) => {
  const hasPaidListing = listings.some(isPaidListing);
  if (hasPaidListing || !group.isPackage || listings.length === 0) {
    return { hasPaidListing, pricesByGroup: undefined };
  }
  const pricesByGroup = await getGroupPackagePricesByGroupIds([group.id]);
  const rows = requiredMapValue(pricesByGroup, group.id);
  if (rows.some((row) => (row.packagePrice ?? 0) > 0)) {
    return { hasPaidListing: true, pricesByGroup };
  }
  const dayRows = await getGroupDayPrices(group.id);
  for (const byDay of dayRows.values()) {
    for (const price of byDay.values()) {
      if (price > 0) return { hasPaidListing: true, pricesByGroup };
    }
  }
  return { hasPaidListing: false, pricesByGroup };
};

/** Only the roster shows free text, per-ticket answers and change marks.
 * The overview counts choices once per customer, not once per line. */
const groupQuestions = async (
  listingIds: number[],
  attendees: readonly { id: number }[],
  privateKey?: CryptoKey,
): Promise<AttendeeQuestionData | undefined> => {
  if (attendees.length === 0) return;
  const assigned = await getQuestionsWithListingIds(listingIds);
  const { questions } = assigned;
  if (questions.length === 0) return;
  const attendeeIds = unique(attendees.map(({ id }) => id));
  if (privateKey) {
    return answeredQuestionData(() => Promise.resolve(assigned))(
      listingIds,
      attendeeIds,
      privateKey,
    );
  }
  const attendeeAnswerMap = questions.some(
    (question) => question.answers.length > 0,
  )
    ? await getAttendeeAnswersBatch(attendeeIds, { texts: false })
    : new Map<number, number[]>();
  return { attendeeAnswerMap, questions };
};

/** A regular group still has a public page when its members sell out. */
const overviewFlags = async (group: Group, listings: ListingWithCount[]) => {
  const pricing = await groupPricing(group, listings);
  const visible = listings.filter(
    (member) => member.active && buyerSeesMember(group, member),
  );
  const shareable =
    visible.length > 0 &&
    (!group.isPackage ||
      (await groupBookable(group, visible, pricing.pricesByGroup)));
  return { hasPaidListing: pricing.hasPaidListing, shareable };
};

export const loadGroupOverviewPanel = async (
  group: Group,
  canViewLedger = false,
): Promise<JSX.Element> => {
  // Keep the session key check even though the counts need no personal data.
  await requireRequestPrivateKey();
  const includeChoices = !isReadOnly();
  const { attendees, listings, candidates, holidays } =
    await getGroupOverviewRows(group.id, includeChoices);
  const listingIds = listings.map((listing) => listing.id);
  const [flags, money, questionData] = await Promise.all([
    overviewFlags(group, listings),
    listingMoneyTotals(emptyRange, listingIds),
    groupQuestions(listingIds, attendees),
  ]);
  return GroupOverviewPanel({
    ...flags,
    allowedDomain: getEffectiveDomain(),
    attendees,
    group,
    ...(canViewLedger ? { ledgerHref: `/admin/ledger?group=${group.id}` } : {}),
    listings: includeChoices ? sortListings(listings, holidays) : listings,
    money,
    ...(questionData !== undefined ? { questionData } : {}),
    ungroupedListings: includeChoices
      ? sortListings(candidates, holidays)
      : candidates,
  });
};

/** The booking rows set the roster order. The listings supply labels by id. */
export const loadGroupAttendeesPanel = async (
  group: Group,
): Promise<JSX.Element> => {
  const [privateKey, listings] = await Promise.all([
    requireRequestPrivateKey(),
    getListingsByGroupId(group.id),
  ]);
  const listingIds = listings.map((listing) => listing.id);
  const rawAttendees = await getAttendeesByListingIds(listingIds);
  const hasPaidListing =
    rawAttendees.length > 0 &&
    (await groupPricing(group, listings)).hasPaidListing;
  const [attendees, questionData, pairBookings] = await Promise.all([
    decryptAttendees(rawAttendees, privateKey, hasPaidListing),
    groupQuestions(listingIds, rawAttendees, privateKey),
    getPairBookings(rawAttendees.map(linePair)),
  ]);
  return GroupAttendeesPanel({
    allowedDomain: getEffectiveDomain(),
    attendees,
    group,
    listings,
    pairBookings,
    phonePrefix: settingsRead.phonePrefix,
    ...(questionData !== undefined ? { questionData } : {}),
  });
};

/** A null price leaves the box blank. Zero means free in this package. */
export const loadGroupEditPanel = async (
  group: Group,
): Promise<JSX.Element> => {
  const categoriesEnabled = settingsRead.features.categories;
  const [{ listings, rows, dayPrices }, categories, selectedCategoryIds] =
    await Promise.all([
      readPage({
        dayPrices: groupDayPricesPart(group.id),
        listings: groupListingsPart(group.id),
        rows: pageRows(groupPackagePriceRows([group.id])),
      }),
      categoriesEnabled ? getAdminCategories() : undefined,
      categoriesEnabled
        ? categoryGroupLinks.categoryIdsForItem(group.id)
        : undefined,
    ]);
  const members: PackageMemberValues = new Map(
    rows.map((row) => [
      row.listingId,
      {
        dayPrices: dayPrices.get(row.listingId) ?? new Map(),
        price: row.packagePrice,
        quantity: row.quantity,
      },
    ]),
  );
  return GroupEditPanel({
    categories,
    group,
    listings,
    members,
    selectedCategoryIds,
  });
};

/** Build the Images tab: current linked images plus upload/existing selection. */
export const loadGroupImagesPanel = (group: Group): Promise<JSX.Element> =>
  loadItemImagesPanel("group", group.id, `/admin/groups/${group.id}`);
