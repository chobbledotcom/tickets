/** Each group tab reads only the fields that it shows. */

import { listingMoneyTotalsPart } from "#accounting/listing-money-totals.ts";
import { emptyRange } from "#accounting/range.ts";
import { rosterBookings } from "#booking/ticket-moves.ts";
import { decryptAttendees } from "#db/attendees/pii.ts";
import { categoryGroupLinks } from "#db/categories.ts";
import { knownPart, readPage } from "#db/fill-together.ts";
import {
  type GroupPricing,
  groupOverviewParts,
  groupPriceParts,
  groupPricingPart,
  groupRosterParts,
} from "#db/groups/candidates.ts";
import { groupListingsPart } from "#db/groups.ts";
import type { SystemNote } from "#db/notes/types.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import {
  choiceAnswersPart,
  questionDataPart,
} from "#db/questions/attendee-answers/reads.ts";
import { settingsRead } from "#db/settings/read.ts";
import { unique } from "#fp";
import { type PageCtx, panelWithBanner } from "#routes/admin/entity-pages.ts";
import {
  buyerSeesMember,
  groupBookable,
} from "#routes/public/group-liveness.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { getSavedFormData } from "#shared/forms/saved-data.ts";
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
import { loadItemImagesPanel } from "./item-images.ts";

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
  return {
    details: {
      ...(await overviewFlags(group, listings, pricing)),
      ...(isOwnerRole(ctx.session.adminLevel)
        ? { ledgerHref: `/admin/ledger?group=${group.id}` }
        : {}),
      attendees,
      listings: includeChoices ? sortListings(listings, holidays) : listings,
      money,
      questionData: { attendeeAnswerMap, questions },
      ungroupedListings: includeChoices
        ? sortListings(candidates, holidays)
        : candidates,
    },
    notes,
  };
};

export const loadGroupOverview = groupPanel({
  load: groupOverviewData,
  render: GroupOverviewPanel,
});

const groupRosterData = async (group: Group) => {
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
  return {
    details: {
      attendees: await decryptAttendees(raw, key, pricing.hasPaidListing),
      listings,
      // The display hides refunds on free listings. Check-in still excludes them.
      pairBookings: rosterBookings(raw),
      phonePrefix: settingsRead.phonePrefix,
      ...(questionData !== undefined ? { questionData } : {}),
    },
    notes,
  };
};

export const loadGroupRoster = groupPanel({
  load: groupRosterData,
  render: GroupAttendeesPanel,
});

/** A null price leaves the box blank. Zero means free in this package. */
export const loadGroupEditPanel = async (
  group: Group,
): Promise<JSX.Element> => {
  const { listings, rows, dayPrices, categories } = await runWithPrimaryReads(
    () =>
      readPage({
        ...groupPriceParts(group.id),
        categories: settingsRead.features.categories
          ? categoryGroupLinks.choicesPart(group.id)
          : knownPart(null),
        listings: groupListingsPart(group.id),
      }),
  );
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
    categories: categories?.options,
    group,
    listings,
    members,
    selectedCategoryIds: getSavedFormData() ? undefined : categories?.selected,
  });
};

/** Build the Images tab: current linked images plus upload/existing selection. */
export const loadGroupImagesPanel = (group: Group): Promise<JSX.Element> =>
  loadItemImagesPanel("group", group.id, `/admin/groups/${group.id}`);
