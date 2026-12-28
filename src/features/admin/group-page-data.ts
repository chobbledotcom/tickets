/** Each group tab reads only the fields that it shows. */

import { listingMoneyTotalsForIdQueryPart } from "#accounting/listing-money-totals.ts";
import { emptyRange } from "#accounting/range.ts";
import { rosterBookings } from "#booking/ticket-moves.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  primaryPageRows,
  readPage,
} from "#db/fill-together.ts";
import {
  type GroupPricing,
  groupAnswerDataParts,
  groupChoiceAnswersPart,
  groupListingAccountIds,
  groupOverviewParts,
  groupPriceParts,
  groupPricingFrom,
  groupPricingReadParts,
  groupRosterParts,
} from "#db/groups/candidates.ts";
import { groupListingsPart } from "#db/groups.ts";
import type { SystemNote } from "#db/notes/types.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type PageCtx, panelWithBanner } from "#features/admin/entity-pages.ts";
import { categoryGroupLinks } from "#features/categories/db.ts";
import { ItemImagesPanel } from "#features/images/admin-templates.tsx";
import { itemImagesPart } from "#features/images/item-routes.ts";
import { packageShareable } from "#features/public/group-liveness.ts";
import { buyerSeesMember } from "#features/public/group-members.ts";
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
import { type Group, isOwnerRole, type ListingWithCount } from "#types";
import { groupNoteFeature } from "./catalog-notes.ts";
import { panelsWithNotes } from "./record-notes.ts";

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

const readGroupTab = <Parts extends Record<string, PagePart<unknown>>>(
  group: Group,
  key: CryptoKey,
  parts: Parts,
) =>
  readPage({
    ...parts,
    ...groupPricingReadParts(group),
    notes: groupNoteFeature.page.notesPartFor(group, key),
  });

const groupPanel = <Details>({
  load,
  render,
}: {
  load: (
    group: Group,
    ctx: PageCtx,
  ) => Promise<{ notes: SystemNote[]; details: Details }>;
  render: (
    data: Details & { group: Group; allowedDomain: string },
  ) => JSX.Element;
}) =>
  panelWithBanner({
    banner: (group, ctx, { notes }) =>
      groupNoteFeature.page.banner(group, ctx, notes),
    load,
    render: (group, _ctx, { details }) =>
      render({ ...details, allowedDomain: getEffectiveDomain(), group }),
  });

const groupOverviewData = async (group: Group, ctx: PageCtx) => {
  const key = await requireRequestPrivateKey();
  const includeChoices = !isReadOnly();
  const overview = await readGroupTab(group, key, {
    ...groupOverviewParts(group.id, includeChoices),
    attendeeAnswerMap: groupChoiceAnswersPart(group.id),
    money: listingMoneyTotalsForIdQueryPart(
      emptyRange,
      groupListingAccountIds(group.id),
    ),
  });
  const pricing = groupPricingFrom(
    group,
    overview.listings,
    overview.dayPrices,
    overview.rows,
  );
  return {
    details: {
      ...(await overviewFlags(group, overview.listings, pricing)),
      ...(isOwnerRole(ctx.session.adminLevel)
        ? { ledgerHref: `/admin/ledger?group=${group.id}` }
        : {}),
      attendees: overview.attendees,
      listings: includeChoices
        ? sortListings(overview.listings, overview.holidays)
        : overview.listings,
      money: overview.money,
      questionData: {
        attendeeAnswerMap: overview.attendeeAnswerMap,
        questions: overview.questions,
      },
      ungroupedListings: includeChoices
        ? sortListings(overview.candidates, overview.holidays)
        : overview.candidates,
    },
    notes: overview.notes,
  };
};

export const loadGroupOverview = groupPanel({
  load: groupOverviewData,
  render: GroupOverviewPanel,
});

const groupRosterData = async (group: Group) => {
  const key = await requireRequestPrivateKey();
  const roster = await readGroupTab(group, key, {
    ...groupRosterParts(group.id),
    ...groupAnswerDataParts(group.id, key),
  });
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
  return {
    details: {
      attendees: await decryptAttendees(
        roster.raw,
        key,
        pricing.hasPaidListing,
      ),
      listings: roster.listings,
      // The display hides refunds on free listings. Check-in still excludes them.
      pairBookings: rosterBookings(roster.raw),
      phonePrefix: settingsRead.phonePrefix,
      ...(questionData !== undefined ? { questionData } : {}),
    },
    notes: roster.notes,
  };
};

export const loadGroupRoster = groupPanel({
  load: groupRosterData,
  render: GroupAttendeesPanel,
});

export const withGroupNotes = panelsWithNotes(groupNoteFeature.page);

/** The prices keep the whole edit form on the primary. */
const groupEditPart = (group: Group) =>
  combinePageParts(
    {
      ...groupPriceParts(group.id, primaryPageRows),
      categories: settingsRead.features.categories
        ? categoryGroupLinks.choicesPart(group.id)
        : knownPart(null),
      listings: groupListingsPart(group.id),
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
        group,
        listings,
        members,
        selectedCategoryIds: categories?.selected,
      };
    },
  );

export const groupEditPanel = withGroupNotes(groupEditPart, GroupEditPanel);

export const groupImagesPanel = withGroupNotes(
  (group) => itemImagesPart("group", group.id, `/admin/groups/${group.id}`),
  ItemImagesPanel,
);
