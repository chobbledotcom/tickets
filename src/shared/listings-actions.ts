/**
 * Shared listing business logic used by both admin HTML routes and JSON API.
 *
 * These functions encapsulate validation, deletion, and state changes
 * so that the route handlers remain thin response formatters.
 */

import * as v from "valibot";
import { hmacHash } from "#crypto/hashing.ts";
import type { BlindIndex } from "#crypto/sealed.ts";
import { logActivity } from "#db/activity-log.ts";
import { resultRows, type TxScope, withTransaction } from "#db/client.ts";
import { checkGroupListingSettings } from "#db/groups/homogeneity.ts";
import { getGroupsById, getListingsByGroupIds } from "#db/groups.ts";
import {
  edgeIncompatibilityAfterChange,
  listingChildren,
  listingParents,
} from "#db/listing-parents.ts";
import { syncListingPrices } from "#db/listing-price-sync.ts";
import { refuseUndatedSwitchTx } from "#db/listings/daily-switch.ts";
import { deleteListing } from "#db/listings/delete.ts";
import {
  type ListingCheck,
  refusalWhileRows,
} from "#db/listings/delete-check.ts";
import {
  getListingWithCountPrimary,
  isSlugTaken,
} from "#db/listings/records.ts";
import { isNameTakenAnywhere } from "#db/name-registry.ts";
import { records } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { liveListingRefusal } from "#db/subscriptions.ts";
import { firstProblem, requiredMapValue } from "#fp";
import { t } from "#i18n";
import {
  deactivationOrphanedAddOnError,
  listingSaveOrphanedAddOnTx,
} from "#shared/add-on-reachability.ts";
import { formatCurrency } from "#shared/currency.ts";
import {
  dayPriceFieldsFromInput,
  listingInputToEdge,
} from "#shared/listing-edge.ts";
import {
  packageMemberError,
  planInGroupError,
  planRuleError,
} from "#shared/package-membership.ts";
import {
  LISTING_FIELDS,
  type ListingInput,
} from "#shared/records/listing-fields.ts";
import { parseUpdateSlug } from "#shared/rest/crud-parsers.ts";
import { optionalFieldsSchema } from "#shared/rest/field-kinds.ts";
import { transferValues } from "#shared/rest/field-reads.ts";
import { errorResult, type Failure } from "#shared/result.ts";
import {
  generateUniqueSlug,
  normalizeSlug,
  type SlugWithIndex,
} from "#shared/slug.ts";
import { deleteListingAttachmentFile } from "#shared/storage-cleanup.ts";
import { recurringPlanError } from "#shared/subscriptions/listing-rules.ts";
import { validateSafeServerFetchUrl } from "#shared/url-safety.ts";
import {
  availableDayCounts,
  type Group,
  type Listing,
  type ListingWithCount,
} from "#types";

/** Generate a unique listing slug, retrying on collision */
export const generateUniqueListingSlug = (excludeListingId?: number) =>
  generateUniqueSlug(hmacHash, (slug) => isSlugTaken(slug, excludeListingId));

/**
 * The date a save writes. The date box hides whenever the listing is daily,
 * before or after this save. A hidden box submits an empty value. That empty
 * value must not wipe the stored date: the owner can still switch the type
 * back to standard and get the date back. A typed date always writes.
 */
export const keepDailyListingDate = (
  submitted: string,
  stored: Pick<Listing, "date" | "listingType">,
  wouldBeType: Listing["listingType"] | undefined,
): string => {
  if (submitted !== "") return submitted;
  return stored.listingType === "daily" || wouldBeType === "daily"
    ? stored.date
    : "";
};

/** Parse an update body's optional slug with the listing slug rules: normalise
 * it and recompute its lookup index. A body without a slug keeps the existing
 * one. */
export const parseUpdatedListingSlug = (
  body: Record<string, unknown>,
  existingSlug: string,
): Promise<{
  slug: string;
  slugIndex: BlindIndex;
}> => parseUpdateSlug(body, existingSlug, normalizeSlug, hmacHash);

/** Validate max_price is at least unit_price + 100 cents */
const validateMaxPrice = (input: ListingInput): string | null => {
  const minPrice = (input.unitPrice ?? 0) + 100;
  return input.maxPrice < minPrice
    ? `Maximum price must be at least ${formatCurrency(
        100,
      )} more than the price`
    : null;
};

/** Facts a caller preloads to validate many listings with one shared read. */
export type ListingValidationContext = {
  siblingsByGroup?: Map<number, ListingWithCount[]>;
};

/** An edit supplies its listing id. An import can share the group lookup. */
type ListingUpdateCheck<Problem = string> = (
  input: ListingInput,
  existingId?: number,
  preloaded?: ListingValidationContext,
) => Promise<Problem | null>;

/** The package-membership error for a listing joining `group`, or null when the
 * group is not a package or the listing is a valid member. A package member
 * must not be priced by the buyer or be another listing's add-on. It can gate
 * children only on a VISIBLE package. A hidden package collapses members to
 * the package name. Allowing a member's child selector exposes them. Shares
 * the rules with the group-side save via {@link packageMemberError}. (Brand-new
 * child edges submitted on the same write are caught before the row commits
 * in the API's prepareChildEdges.) */
const packageMembershipError = async (
  group: Group,
  name: string,
  canPayMore: boolean,
  existingId: number | undefined,
): Promise<string | null> => {
  if (!group.isPackage) return null;
  // A create has no edges yet, and pay-what-you-want is decided by the listing
  // alone — either way the rules run without an edge read.
  const [childIds, parentIds] =
    existingId === undefined || canPayMore
      ? [[], []]
      : await Promise.all([
          listingChildren.getIds(existingId),
          listingParents.getIds(existingId),
        ]);
  return packageMemberError(
    { canPayMore: canPayMore, name },
    { childIds, parentIds },
    group.hidePackageListings,
  );
};

const validateListingGroup: ListingUpdateCheck = async (
  input,
  existingId,
  preloaded,
) => {
  const groupIds = input.wouldBeGroupIds ?? input.groupIds ?? [];
  if (groupIds.length === 0) return null;
  const planRule = planInGroupError(input.assignBuiltSite, input.name);
  if (planRule) return planRule;
  // Only pay-what-you-want pricing is package-incompatible: a package needs an
  // operator-set price per member. Daily/customisable members are packageable
  // (the group keeps members homogeneous, sharing one date/day-count selector).
  const incompatibleByType = input.canPayMore ?? false;
  // Batch per-group reads so joining many groups (for example, on catalog
  // import) stays under the N+1 read guard. Load cached groups once and query
  // siblings for all referenced groups once, then check compatibility in memory.
  const groupsById = await getGroupsById();
  const siblingsByGroup =
    preloaded?.siblingsByGroup ?? (await getListingsByGroupIds(groupIds));
  return firstProblem(async (groupId: number): Promise<string | null> => {
    const checked = checkGroupListingSettings(
      groupsById.get(groupId),
      () => requiredMapValue(siblingsByGroup, groupId),
      // The DB column defaults to "standard" when omitted (for example, a JSON
      // API create sending group_ids without listing_type). Validate against
      // that default so standard groups do not look like type mismatches.
      {
        customisableDays: input.customisableDays ?? false,
        id: existingId ?? 0,
        listingType: input.listingType ?? "standard",
      },
      existingId ?? 0,
    );
    if (!checked.ok) return checked.error;

    return packageMembershipError(
      checked.group,
      input.name,
      incompatibleByType,
      existingId,
    );
  })(groupIds);
};

const validateCustomisableDays = (input: ListingInput): string | null => {
  if (!input.customisableDays) return null;
  if (input.canPayMore) {
    return t("error.customisable_days_with_pay_more");
  }
  // The priced day counts within range are exactly what availableDayCounts
  // derives, so reuse the normalized day-price fields rather than recomputing
  // the same filter here.
  return availableDayCounts(dayPriceFieldsFromInput(input)).length === 0
    ? "Set a price for at least one day count (1 up to the maximum days)"
    : null;
};

/** Validate renewal-tier configuration (months-per-unit and assigned site). */
const validateRenewalConfig = (input: ListingInput): string | null => {
  if ((input.monthsPerUnit ?? 0) > 0 && !(input.purchaseOnly && input.hidden)) {
    return t("error.months_per_unit_needs_flags");
  }
  // A plan is never also a renewal tier, or renewal completion double-grants.
  return planRuleError(input.assignBuiltSite, [
    [(input.initialSiteMonths ?? 0) <= 0, "error.initial_site_months_required"],
    [(input.monthsPerUnit ?? 0) > 0, "error.assign_built_site_not_tier"],
  ]);
};

/**
 * Re-validate every parent/child edge touching this listing against its
 * pending field values. A type, duration, or renewal change cannot leave an
 * edge the booking gate cannot honour. No-op for creates (no edges yet). The
 * add-on reachability half of the save runs later, inside the row write's
 * transaction (see {@link listingSaveOrphanedAddOnTx}).
 */
const validateListingEdges: ListingUpdateCheck = async (input, existingId) => {
  if (existingId === undefined) return null;
  return edgeIncompatibilityAfterChange(listingInputToEdge(input, existingId));
};

/** The listing name's own check. It must be unique across BOTH listings and
 *  groups (create and edit alike), so the catalog can be referenced by name
 *  for import/export. The named record caps its length at both doors. */
const listingNameError = async (
  name: string,
  existingId?: number,
): Promise<string | null> =>
  (await isNameTakenAnywhere(
    name,
    existingId === undefined ? undefined : { id: existingId, kind: "listing" },
  ))
    ? t("error.name_in_use")
    : null;

/** Validate a listing's minimum quantity. It must hold with the per-order
 *  maximum: a whole number of at least 1, and at most that maximum. An absent
 *  maximum on a create stores 1, so an absent minimum pairs with it. */
const validateMinQuantity = (input: ListingInput): string | null => {
  const minimum = input.minQuantity;
  if (minimum === undefined) return null;
  // The API projection type-checks the value as a number only, so a fractional
  // body value arrives here and refuses like any other non-quantity.
  if (!Number.isInteger(minimum) || minimum < 1) {
    return t("error.listing_min_quantity_whole");
  }
  return minimum > (input.maxQuantity ?? 1)
    ? t("error.listing_min_quantity_above_max")
    : null;
};

/** Only a name or slug that another record holds is a conflict. */
export const listingInputFailure: ListingUpdateCheck<
  Failure & { status?: number }
> = async (input, existingId, preloaded) => {
  const nameError = await listingNameError(input.name, existingId);
  if (nameError) return { ...errorResult(nameError), status: 409 };
  // The booking form parses this string into contact-field names and drops
  // the ones it does not know. An unknown token collects nothing, without a
  // word to the operator. Reject it instead, on the web form and the admin
  // JSON API alike.
  if (!v.is(optionalFieldsSchema, input.fields)) {
    return errorResult(t("error.listing_fields_unknown"));
  }
  if (existingId !== undefined && (await isSlugTaken(input.slug, existingId))) {
    return { ...errorResult(t("error.slug_in_use")), status: 409 };
  }
  const error = await listingFieldsError(input, existingId, preloaded);
  return error === null ? null : errorResult(error);
};

export const validateListingInput: ListingUpdateCheck = async (
  input,
  existingId,
  preloaded,
) => {
  const failure = await listingInputFailure(input, existingId, preloaded);
  return failure?.error ?? null;
};

const listingFieldsError: ListingUpdateCheck = async (
  input,
  existingId,
  preloaded,
) => {
  const minError = validateMinQuantity(input);
  if (minError) return minError;
  if (input.canPayMore) {
    const maxPriceError = validateMaxPrice(input);
    if (maxPriceError) return maxPriceError;
  }
  const customisableError = validateCustomisableDays(input);
  if (customisableError) return customisableError;
  const groupError = await validateListingGroup(input, existingId, preloaded);
  if (groupError) return groupError;
  const edgeError = await validateListingEdges(input, existingId);
  if (edgeError) return edgeError;

  return (
    validateSafeServerFetchUrl(
      input.thankYouUrl,
      "Thank you URL must be a public https:// domain",
    ) ??
    validateSafeServerFetchUrl(
      input.webhookUrl,
      "Webhook URL must be a public https:// domain",
    ) ??
    validateRenewalConfig(input) ??
    recurringPlanError(input)
  );
};

/** The rules of a listing delete, in the order that they answer. A booking
 * whose subscription still charges refuses, because the bookings go with the
 * listing. A link from a stock item or pool also prevents deletion. A deleted
 * listing serves no page, so the deactivation add-on rule applies too. */
const LISTING_DELETE_CHECKS: readonly ListingCheck[] = [
  liveListingRefusal,
  refusalWhileRows(
    (listingId) => {
      const items = from(tables.stock_item_listings).where({ listingId });
      const pools = from(tables.stock_pool_listings).where({ listingId });
      return sql`SELECT 1 WHERE ${items.exists()} OR ${pools.exists()}`;
    },
    () => t("error.listing_has_stock"),
  ),
  (listingId, tx) => deactivationOrphanedAddOnError(new Set([listingId]), tx),
];

/** Why the listing cannot be deleted, or null. */
export const listingDeleteError: ListingCheck = (listingId, tx) =>
  firstProblem((check: ListingCheck) => check(listingId, tx))(
    LISTING_DELETE_CHECKS,
  );

/**
 * Run one guarded lifecycle write. The orphaned-add-on guard and write share
 * one transaction, so no concurrent write can land between them. Returns the
 * guard's refusal, or null when the write committed.
 */
export const guardedListingWrite = async (
  guard: (tx: TxScope) => Promise<string | null>,
  write: (tx: TxScope) => Promise<void>,
): Promise<string | null> =>
  withTransaction(async (tx) => {
    const refusal = await guard(tx);
    if (refusal !== null) return refusal;
    await write(tx);
    return null;
  });

/**
 * Delete a listing under the orphaned-add-on guard. The guard and DB deletes
 * share one write transaction, then the attachment file goes and deletion is
 * logged. The file follows the commit, so a failed database delete cannot
 * leave a live listing pointing at an already-removed file. Returns the
 * guard's refusal, or null when the delete committed.
 */
export const performListingDelete = async (
  listing: ListingWithCount,
): Promise<string | null> => {
  const refusal = await guardedListingWrite(
    (tx) => listingDeleteError(listing.id, tx),
    (tx) => deleteListing(listing.id, tx),
  );
  if (refusal !== null) return refusal;
  await deleteListingAttachmentFile(listing, "listing deletion");
  await logActivity(
    `Listing '${listing.name}' deleted (${listing.attendeeCount} attendee(s) removed)`,
  );
  return null;
};

/** The copy keeps the stored fields but does not own the source attachment. */
export const buildDuplicateListingInput = (
  source: Listing,
  overrides: Partial<ListingInput> & SlugWithIndex<BlindIndex>,
): ListingInput => ({
  // The declared fields of a stored listing are the fields of its input.
  ...(transferValues(LISTING_FIELDS, source) as Partial<ListingInput>),
  attachmentName: "",
  attachmentUrl: "",
  // An empty day-price map is left out of the transfer values, so the source's
  // day prices pass through here. An override can still replace them.
  dayPrices: source.dayPrices,
  maxAttendees: source.maxAttendees,
  maxPrice: source.maxPrice,
  name: source.name,
  ...overrides,
});

export type ToggleActiveResult =
  | { updated: ListingWithCount }
  | { missing: true }
  | { noChange: true }
  | { error: string };

/** Whether the listing's stored state already matches the wanted one. The
 *  page and the JSON API share this one rule. Each surface keeps its own
 *  message for it. */
export const listingAlreadyInState = (
  listingActive: boolean,
  wantedActive: boolean,
): boolean => listingActive === wantedActive;

/**
 * Toggle listing active state, log activity, and return the updated listing.
 *
 * A DEACTIVATION runs the same orphaned-add-on guard as the HTML deactivate
 * route ({@link deactivationOrphanedAddOnError}). The JSON API toggle cannot
 * orphan a child-scoped add-on that the HTML route blocks. The guard and the
 * write share one transaction, so a concurrent write cannot land between them.
 * Reactivation is unguarded (it only ADDS a reachable page). Returns
 * `{ noChange }` when the listing is already in the target state.
 */
export const toggleListingActive = async (
  listingId: number,
  listing: ListingWithCount,
  active: boolean,
): Promise<ToggleActiveResult> => {
  const outcome = await withTransaction(
    async (tx): Promise<ToggleActiveResult | null> => {
      // The stored state decides, not the loaded row. Replica lag can leave
      // the row stale, so deciding noChange from it skips the operator's write.
      const [row] = resultRows(
        await tx.execute(records.listings.byId(listingId).pick("active")),
      );
      if (row === undefined) return { missing: true };
      if (listingAlreadyInState(row.active, active)) return { noChange: true };
      if (!active) {
        const refusal = await deactivationOrphanedAddOnError(
          new Set([listingId]),
          tx,
        );
        if (refusal !== null) return { error: refusal };
      }
      // The row write, the price mirror and the activity log all join the tx of
      // the guard. A failure in one rolls all three back, so a retry runs all.
      await tx.execute(
        await records.listings.updateStatement(listingId, { active }),
      );
      await syncListingPrices(listingId, tx);
      const verb = active ? "reactivated" : "deactivated";
      await logActivity(
        `Listing '${listing.name}' ${verb}`,
        listingId,
        null,
        tx,
      );
      return null;
    },
  );
  if (outcome !== null) return outcome;
  const updated = await getListingWithCountPrimary(listingId);
  return updated === null ? { missing: true } : { updated };
};

/** The listing save's in-transaction guard. It runs the add-on reachability
 * half, and — unless this save carries a confirmed undated move — it refuses
 * a type switch that leaves undated bookings behind. Both surfaces (the admin
 * HTML form and the admin JSON API) run this hook. So a bare switch can never
 * silently reopen a full listing through either one. */
export const refuseUndatedListingSwitch = async (
  tx: TxScope,
  listingId: number,
  input: ListingInput,
): Promise<string | null> => {
  const addOnRefusal = await listingSaveOrphanedAddOnTx(tx, listingId, input);
  if (addOnRefusal !== null) return addOnRefusal;
  return refuseUndatedSwitchTx(tx, listingId, input.listingType ?? "standard");
};
