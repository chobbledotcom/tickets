import { packageMemberMaps } from "#db/groups/statements.ts";
import type {
  PaidOrderSnapshot,
  SnapshotDayPriceRow,
  SnapshotModifierRow,
  SnapshotRows,
} from "#features/api/payment-processing/snapshot/types.ts";
import { signedModifierValue } from "#features/modifiers/price.ts";
import { byId, groupToMap } from "#fp";
import type { ModifierRef } from "#shared/booking-intent.ts";
import type { ModifierSpec } from "#shared/payments.ts";
import type { RegistrationPackagePricing } from "#shared/registration-package-facts.ts";
import { classifyBookingLedger } from "#shared/session-ledger.ts";
import type { GroupListing } from "#types";

const relationshipMaps = (
  edges: SnapshotRows["childEdges"],
): Pick<PaidOrderSnapshot, "childrenByParentId" | "parentsByChildId"> => ({
  childrenByParentId: groupToMap(
    (edge: SnapshotRows["childEdges"][number]) => edge.parentId,
    (edge) => edge.childId,
  )(edges),
  parentsByChildId: groupToMap(
    (edge: SnapshotRows["childEdges"][number]) => edge.childId,
    (edge) => edge.parentId,
  )(edges),
});

const packagePricing = (
  groups: SnapshotRows["groups"],
  memberships: GroupListing[],
  dayPrices: SnapshotDayPriceRow[],
): Map<number, RegistrationPackagePricing> =>
  new Map(
    groups.map((group) => {
      const members = memberships.filter((row) => row.groupId === group.id);
      const memberDayPrices = dayPrices.filter(
        (row) => row.groupId === group.id,
      );
      const memberMaps = packageMemberMaps(members);
      return [
        group.id,
        {
          dayPriceMap: new Map(
            [...Map.groupBy(memberDayPrices, (row) => row.listingId)].map(
              ([listingId, rows]) => [
                listingId,
                new Map(rows.map((row) => [row.days, row.unitPrice])),
              ],
            ),
          ),
          memberIds: new Set(members.map((row) => row.listingId)),
          priceMap: memberMaps.prices,
          quantityMap: memberMaps.quantities,
        },
      ];
    }),
  );

const modifierSpecs = (
  refs: ModifierRef[],
  rows: SnapshotModifierRow[],
  scopeRows: SnapshotRows["modifierScopes"],
  visits: number,
): ModifierSpec[] => {
  const rowsById = byId(rows);
  const scopes = Map.groupBy(scopeRows, (row) => row.modifierId);
  return refs.flatMap((ref) => {
    const modifier = rowsById.get(ref.i);
    if (!modifier || modifier.minVisits > visits) return [];
    return [
      {
        id: modifier.id,
        kind: modifier.calcKind,
        listingIds:
          modifier.scope === "all"
            ? null
            : (scopes.get(modifier.id) ?? []).map((row) => row.listingId),
        name: modifier.name,
        quantity: ref.q,
        trigger: modifier.trigger,
        value: signedModifierValue(modifier),
      },
    ];
  });
};

export const buildPaidOrderSnapshot = (
  refs: ModifierRef[],
  rows: SnapshotRows,
  dayPrices: SnapshotDayPriceRow[],
): PaidOrderSnapshot => {
  const publicStatusId = rows.publicStatusIds[0];
  if (publicStatusId === undefined) {
    throw new Error(
      "No customer status has the required is_public_default flag",
    );
  }
  const visits = Math.max(0, ...rows.visitCounts);
  const pricingByGroup = packagePricing(
    rows.groups,
    rows.memberships,
    dayPrices,
  );
  return {
    ...relationshipMaps(rows.childEdges),
    ledger: classifyBookingLedger(
      rows.ledger.hasLegs,
      rows.ledger.ownerAttendeeId,
    ),
    listingsById: new Map(
      rows.listings.map((listing) => [listing.id, listing]),
    ),
    modifierSpecs: modifierSpecs(
      refs,
      rows.modifiers,
      rows.modifierScopes,
      visits,
    ),
    notificationPackages: {
      displays: new Map(
        rows.groups.map((group) => [
          group.id,
          { hideListings: group.hideListings, name: group.name },
        ]),
      ),
      pricingByGroup,
    },
    publicStatusId,
  };
};
