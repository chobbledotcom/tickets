/** Each group tab reads only the fields that it shows. */

import { listingMoneyTotalsPart } from "#accounting/listing-money-totals.ts";
import { emptyRange } from "#accounting/range.ts";
import { rosterBookings } from "#booking/ticket-moves.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { categoryGroupLinks, getAdminCategories } from "#db/categories.ts";
import { type PagePart, pageRows, readPage } from "#db/fill-together.ts";
import { groupOverviewParts, groupRosterParts } from "#db/groups/candidates.ts";
import { groupListingsPart, groupPackagePriceRows } from "#db/groups.ts";
import { groupDayPricesPart } from "#db/listing-prices.ts";
import {
  choiceAnswersPart,
  questionDataPart,
} from "#db/questions/attendee-answers/reads.ts";
import { settingsRead } from "#db/settings/read.ts";
import { unique } from "#fp";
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
import {
  type Group,
  type GroupListing,
  isPaidListing,
  type ListingWithCount,
} from "#types";
import { groupNoteFeature } from "./catalog-notes.ts";
import { loadItemImagesPanel } from "./item-images.ts";

const groupPriceParts = (id: number) => ({
  dayPrices: groupDayPricesPart(id),
  rows: pageRows(groupPackagePriceRows([id])),
});

type GroupPricing = {
  hasPaidListing: boolean;
  members?: GroupListing[];
};

const hasPaidDay = (prices: Map<number, Map<number, number>>) => {
  for (const byDay of prices.values()) {
    for (const price of byDay.values()) {
      if (price > 0) return true;
    }
  }
  return false;
};

/** A free member can have a positive package price. Keep the member rows
 * for the capacity check on the overview. */
const groupPricingPart = (
  group: Group,
  listings: ListingWithCount[],
): PagePart<GroupPricing> => {
  const hasPaidListing = listings.some(isPaidListing);
  if (hasPaidListing || !group.isPackage || listings.length === 0) {
    return { reads: [], rows: () => ({ hasPaidListing }) };
  }
  const { dayPrices, rows } = groupPriceParts(group.id);
  return {
    reads: [...rows.reads, ...dayPrices.reads],
    rows: () => {
      const members = rows.rows();
      const paid = members.some((row) => (row.packagePrice ?? 0) > 0);
      return { hasPaidListing: paid || hasPaidDay(dayPrices.rows()), members };
    },
  };
};

/** One customer can hold tickets for several members. */
const customerIds = (lines: readonly { id: number }[]) =>
  unique(lines.map(({ id }) => id));

/** A regular group still has a public page when its members sell out. */
const overviewFlags = async (
  group: Group,
  listings: ListingWithCount[],
  pricing: GroupPricing,
) => {
  const visible = listings.filter(
    (member) => member.active && buyerSeesMember(group, member),
  );
  const shareable =
    visible.length > 0 &&
    (!group.isPackage ||
      (await groupBookable(
        group,
        visible,
        pricing.members ? new Map([[group.id, pricing.members]]) : undefined,
      )));
  return { hasPaidListing: pricing.hasPaidListing, shareable };
};

export const loadGroupOverview = async (
  group: Group,
  canViewLedger = false,
) => {
  const key = await requireRequestPrivateKey();
  const includeChoices = !isReadOnly();
  const { attendees, listings, candidates, holidays, notes, questions } =
    await readPage({
      ...groupOverviewParts(group.id, includeChoices),
      notes: groupNoteFeature.page.notesPartFor(group, key),
    });
  const listingIds = listings.map((listing) => listing.id);
  const hasChoices = questions.some((question) => question.answers.length > 0);
  const { attendeeAnswerMap, money, pricing } = await readPage({
    attendeeAnswerMap: choiceAnswersPart(
      hasChoices ? customerIds(attendees) : [],
    ),
    money: listingMoneyTotalsPart(emptyRange, listingIds),
    pricing: groupPricingPart(group, listings),
  });
  const panel = GroupOverviewPanel({
    ...(await overviewFlags(group, listings, pricing)),
    allowedDomain: getEffectiveDomain(),
    attendees,
    group,
    ...(canViewLedger ? { ledgerHref: `/admin/ledger?group=${group.id}` } : {}),
    listings: includeChoices ? sortListings(listings, holidays) : listings,
    money,
    questionData: { attendeeAnswerMap, questions },
    ungroupedListings: includeChoices
      ? sortListings(candidates, holidays)
      : candidates,
  });
  return { notes, panel };
};

export const loadGroupRoster = async (group: Group) => {
  const key = await requireRequestPrivateKey();
  const { listings, notes, questions, raw } = await readPage({
    ...groupRosterParts(group.id),
    notes: groupNoteFeature.page.notesPartFor(group, key),
  });
  const { pricing, questionData } = await readPage({
    pricing: groupPricingPart(group, raw.length ? listings : []),
    questionData: questionDataPart(
      { questions },
      listings.map((listing) => listing.id),
      questions.length ? customerIds(raw) : [],
      key,
    ),
  });
  const panel = GroupAttendeesPanel({
    allowedDomain: getEffectiveDomain(),
    attendees: await decryptAttendees(raw, key, pricing.hasPaidListing),
    group,
    listings,
    // The display hides refunds on free listings. Check-in still excludes them.
    pairBookings: rosterBookings(raw),
    phonePrefix: settingsRead.phonePrefix,
    ...(questionData !== undefined ? { questionData } : {}),
  });
  return { notes, panel };
};

/** A null price leaves the box blank. Zero means free in this package. */
export const loadGroupEditPanel = async (
  group: Group,
): Promise<JSX.Element> => {
  const categoriesEnabled = settingsRead.features.categories;
  const [{ listings, rows, dayPrices }, categories, selectedCategoryIds] =
    await Promise.all([
      readPage({
        ...groupPriceParts(group.id),
        listings: groupListingsPart(group.id),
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
