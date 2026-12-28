/** Each group tab reads only the fields that it shows. */

import { listingMoneyTotalsForIdQueryPart } from "#accounting/listing-money-totals.ts";
import { emptyRange } from "#accounting/range.ts";
import { rosterBookings } from "#booking/ticket-moves.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import {
  combinePageParts,
  knownPart,
  primaryPageRows,
} from "#db/fill-together.ts";
import {
  type GroupPricing,
  groupAnswerDataParts,
  groupChoiceAnswersPart,
  groupListingAccountIds,
  groupOverviewParts,
  groupPriceParts,
  groupPricingFrom,
  groupRosterParts,
} from "#db/groups/candidates.ts";
import { groupListingsPart } from "#db/groups.ts";
import { settingsRead } from "#db/settings/read.ts";
import { panelPart } from "#features/admin/entity-pages.ts";
import { categoryGroupLinks } from "#features/categories/db.ts";
import { ItemImagesPanel } from "#features/images/admin-templates.tsx";
import { itemImagesPart } from "#features/images/item-routes.ts";
import { packageShareable } from "#features/public/group-liveness.ts";
import { buyerSeesMember } from "#features/public/group-members.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { sortListings } from "#shared/sort-listings.ts";
import { type Group, isOwnerRole, type ListingWithCount } from "#types";
import { GroupAttendeesPanel } from "./attendees-panel.tsx";
import { GroupEditPanel, type PackageMemberValues } from "./form-templates.tsx";
import { GroupOverviewPanel } from "./overview-panel.tsx";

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
      (await packageShareable({ group, members: visible }, pricing.members)));
  return { hasPaidListing: pricing.hasPaidListing, shareable };
};

const overviewPart = (id: number, includeChoices: boolean) =>
  combinePageParts(
    {
      ...groupOverviewParts(id, includeChoices),
      ...groupPriceParts(id),
      attendeeAnswerMap: groupChoiceAnswersPart(id),
      money: listingMoneyTotalsForIdQueryPart(
        emptyRange,
        groupListingAccountIds(id),
      ),
    },
    (overview) => ({ ...overview, includeChoices }),
  );

export const groupOverviewPanel = panelPart(
  (id: number) => overviewPart(id, !isReadOnly()),
  async (overview, group: Group, ctx) => {
    const pricing = groupPricingFrom(
      group,
      overview.listings,
      overview.dayPrices,
      overview.rows,
    );
    return GroupOverviewPanel({
      ...(await overviewFlags(group, overview.listings, pricing)),
      ...(isOwnerRole(ctx.session.adminLevel)
        ? { ledgerHref: `/admin/ledger?group=${group.id}` }
        : {}),
      allowedDomain: getEffectiveDomain(),
      attendees: overview.attendees,
      group,
      listings: overview.includeChoices
        ? sortListings(overview.listings, overview.holidays)
        : overview.listings,
      money: overview.money,
      questionData: {
        attendeeAnswerMap: overview.attendeeAnswerMap,
        questions: overview.questions,
      },
      ungroupedListings: overview.includeChoices
        ? sortListings(overview.candidates, overview.holidays)
        : overview.candidates,
    });
  },
);

const rosterPart = (id: number, key: CryptoKey) =>
  combinePageParts(
    {
      ...groupRosterParts(id),
      ...groupAnswerDataParts(id, key),
      ...groupPriceParts(id),
    },
    (roster) => ({ ...roster, key }),
  );

export const groupRosterPanel = panelPart(
  async (id: number) => rosterPart(id, await requireRequestPrivateKey()),
  async (roster, group: Group) => {
    const pricing = groupPricingFrom(
      group,
      roster.raw.length ? roster.listings : [],
      roster.dayPrices,
      roster.rows,
    );
    const questionData = roster.questions.length
      ? {
          attendeeAnswerMap: roster.attendeeAnswerMap,
          changedAttendeeIds: roster.changedAttendeeIds,
          lineAnswerMap: roster.lineAnswerMap,
          questions: roster.questions,
          textAnswerMap: roster.textAnswerMap,
        }
      : undefined;
    return GroupAttendeesPanel({
      allowedDomain: getEffectiveDomain(),
      attendees: await decryptAttendees(
        roster.raw,
        roster.key,
        pricing.hasPaidListing,
      ),
      group,
      listings: roster.listings,
      // The display hides refunds on free listings. Check-in still excludes them.
      pairBookings: rosterBookings(roster.raw),
      phonePrefix: settingsRead.phonePrefix,
      ...(questionData !== undefined ? { questionData } : {}),
    });
  },
);

/** The prices keep the whole edit form on the primary. */
const groupEditPart = (id: number) =>
  combinePageParts(
    {
      ...groupPriceParts(id, primaryPageRows),
      categories: settingsRead.features.categories
        ? categoryGroupLinks.choicesPart(id)
        : knownPart(null),
      listings: groupListingsPart(id),
    },
    ({ categories, dayPrices, listings, rows }) => {
      // A null price leaves the box blank. Zero means free in this package.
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
      return {
        categories: categories?.options,
        listings,
        members,
        selectedCategoryIds: categories?.selected,
      };
    },
  );

export const groupEditPanel = panelPart(groupEditPart, (data, group: Group) =>
  GroupEditPanel({ ...data, group }),
);

export const groupImagesPanel = panelPart(
  (id: number) => itemImagesPart("group", id, `/admin/groups/${id}`),
  ItemImagesPanel,
);
