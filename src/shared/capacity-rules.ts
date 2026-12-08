// effects: pure
/**
 * Capacity is enforced in three places: the JS preflight, the inline SQL guard
 * in the booking write, and the booking-page limits.
 *
 * Both the JS branches and the SQL fragments derive from this table. The
 * preflight and the write-time guard never disagree on which check applies.
 *
 * This module is pure and never touches the database.
 */

import { amongConstants, type Expr } from "#db/select/expression.ts";
import { requireValue } from "#shared/required-value.ts";
import { type ListingType, ListingTypeSchema } from "#types";

/** The two listing facts that decide which capacity checks apply. */
export type CapacityFacet = {
  listingType: ListingType;
  customisableDays: boolean;
};

/** Every capacity check the system can apply to a booking. */
const CAPACITY_RULE_KEYS = [
  "dateLessCap",
  "perDateCap",
  "groupPoolCap",
  "parentChildUnits",
  "adminOverbookBypass",
] as const;

export type CapacityRuleKey = (typeof CAPACITY_RULE_KEYS)[number];

/** One capacity check plus the listings it applies to. */
export type CapacityRule = {
  key: CapacityRuleKey;
  /** Keeps only the listings this check applies to. */
  appliesTo: (facet: CapacityFacet) => boolean;
};

/** A daily listing's spots are counted for each date it occupies. */
/* jscpd:ignore-start -- one-line equality predicate coincidence */
const bookedPerDate = (facet: CapacityFacet): boolean =>
  facet.listingType === "daily";
/* jscpd:ignore-end */

/** Every listing, whatever its facets. */
const everyListing = (): boolean => true;

/** Every combination of the capacity facets. */
export const allCapacityFacets = (): CapacityFacet[] =>
  ListingTypeSchema.options.flatMap((listingType) =>
    [false, true].map((customisableDays) => ({
      customisableDays,
      listingType,
    })),
  );

/**
 * Check the rule table is coherent before anything derives from it. Each check
 * guards against a specific failure:
 *
 * - A duplicate rule key lets two declarations silently disagree.
 * - A facet with both `dateLessCap` and `perDateCap` double-counts the same
 *   cap. A facet with neither leaves a listing with no own-cap check at all.
 * - A rule that matches no facet is dead, and has no SQL type predicate.
 *
 * Exported so the invariants are unit-testable. Runs once at module load.
 */
export const assertCapacityRulesCoherent = (
  rules: readonly CapacityRule[],
): readonly CapacityRule[] => {
  for (const key of CAPACITY_RULE_KEYS) {
    const declared = rules.filter((rule) => rule.key === key).length;
    if (declared !== 1) {
      throw new Error(
        `Capacity rule "${key}" must be declared exactly once, found ${declared}`,
      );
    }
  }
  const facets = allCapacityFacets();
  for (const facet of facets) {
    const counting = rules.filter(
      (rule) =>
        (rule.key === "dateLessCap" || rule.key === "perDateCap") &&
        rule.appliesTo(facet),
    );
    if (counting.length !== 1) {
      throw new Error(
        `A ${facet.listingType} listing (customisable_days: ${facet.customisableDays}) ` +
          `must have exactly one own-cap counting rule, found ${counting.length}`,
      );
    }
  }
  for (const rule of rules) {
    if (!facets.some((facet) => rule.appliesTo(facet))) {
      throw new Error(`Capacity rule "${rule.key}" applies to no listing`);
    }
  }
  return rules;
};

/**
 * The capacity checks, in the order a booking meets them. Each entry states
 * what the check protects and which listings it covers. Enforcement sites
 * consult this table instead of re-deciding by hand.
 */
export const CAPACITY_RULES: readonly CapacityRule[] =
  assertCapacityRulesCoherent([
    /**
     * dateLessCap — the listing's own `max_attendees` cap, counted as ONE
     * running total across all its bookings (`listings.booked_quantity`).
     * Applies to standard listings: their rows carry no booking range, so a
     * date can never change what "full" means. Counted by
     * `buildListingCountSql` (SQL) and the date-less remaining lookups (JS).
     */
    { appliesTo: (facet) => !bookedPerDate(facet), key: "dateLessCap" },
    /**
     * perDateCap — the listing's own `max_attendees` cap, counted PER DATE by
     * summing the rows whose [start, end) range covers that date. Applies to
     * daily listings: a multi-day booking must fit EVERY day it occupies, and
     * spots freed on one date say nothing about another. Counted by
     * `buildListingCountSql` (SQL) and the per-day expansion in
     * `#shared/db/attendees/capacity/range.ts` (JS). A daily listing therefore has
     * NO date-less own count — date-less surfaces must not treat its running
     * total as remaining stock.
     */
    { appliesTo: bookedPerDate, key: "perDateCap" },
    /**
     * groupPoolCap — a capped group's `max_attendees` is a pool shared by
     * every member listing's bookings. Applies to every listing. Each member
     * drains the pool the way its own cap counts (`dateLessCap` as a running
     * total, `perDateCap` per date). A date-less pool read includes only
     * `dateLessCap` members. Enforced by the NOT EXISTS group clause in
     * `buildDayCapacitySql` (SQL) and the `getGroupRemaining*` lookups (JS).
     */
    { appliesTo: everyListing, key: "groupPoolCap" },
    /**
     * parentChildUnits — a parent and its required child booked together each
     * take a spot in any capped group they share. One combined order needs
     * `PARENT_CHILD_GROUP_UNITS` free spots there. Applies to every listing.
     * Enforced by `parentAndChildFitGroup` and the `ticketsThatFitInPool`
     * ceilings in `#shared/booking/package-cap.ts`.
     */
    { appliesTo: everyListing, key: "parentChildUnits" },
    /**
     * adminOverbookBypass — an admin manually adding or editing a booking can
     * deliberately exceed every cap above. Applies to every listing. Wired as
     * the `allowOverbook` flag on `buildCapacityCheckedInsert` and the
     * attendee create/update/servicing writers.
     */
    { appliesTo: everyListing, key: "adminOverbookBypass" },
  ]);

/** The capacity checks that apply to a listing. */
export const applicableCapacityRules = (
  facet: CapacityFacet,
): ReadonlySet<CapacityRuleKey> =>
  new Set(
    CAPACITY_RULES.filter((rule) => rule.appliesTo(facet)).map(
      (rule) => rule.key,
    ),
  );

/**
 * Whether a listing's own cap is a date-less running total (`dateLessCap`).
 * The booking-page limits use this to decide which listings have date-less
 * stock of their own before a date is chosen.
 */
export const hasDateLessCap = (facet: CapacityFacet): boolean =>
  applicableCapacityRules(facet).has("dateLessCap");

/**
 * The listing types a rule applies to, for consumers that only read
 * `listing_type` (narrow query rows and the SQL guard). A rule whose
 * customisable-days variants disagree cannot be keyed by listing type alone,
 * so this throws rather than ignoring the difference. The `rules` parameter
 * defaults to the production table. Tests pass a bad table to exercise the
 * throw.
 */
export const listingTypesWithRule = (
  key: CapacityRuleKey,
  rules: readonly CapacityRule[] = CAPACITY_RULES,
): ListingType[] => {
  const rule = requireValue(
    rules.find((candidate) => candidate.key === key),
    `Unknown capacity rule "${key}"`,
  );
  return ListingTypeSchema.options.filter((listingType) => {
    const plain = rule.appliesTo({ customisableDays: false, listingType });
    const customisable = rule.appliesTo({
      customisableDays: true,
      listingType,
    });
    if (plain !== customisable) {
      throw new Error(
        `Capacity rule "${key}" depends on customisable_days, so it cannot ` +
          "be keyed by listing type alone",
      );
    }
    return plain;
  });
};

/**
 * SQL predicate matching the listing types a rule applies to, for example
 * `listing.listing_type IN ('daily')`. This bridges the rule table and the
 * inline SQL guard. The guard interpolates these fragments instead of
 * hardcoding type literals, so it matches the JS preflight. The type list is
 * never empty ({@link assertCapacityRulesCoherent} rejects empty rules).
 */
export const capacityRuleTypeSql = (
  key: CapacityRuleKey,
  column: Expr<string>,
): Expr<boolean> => amongConstants(column, listingTypesWithRule(key));

const perDateTypes = listingTypesWithRule("perDateCap");

/**
 * Whether a listing type's own cap is counted per occupied date
 * (`perDateCap`) rather than as one running total (`dateLessCap`). Because
 * every facet has exactly one counting rule ({@link
 * assertCapacityRulesCoherent}), `false` always means the running total
 * applies.
 */
export const countsPerDate = (listingType: ListingType): boolean =>
  perDateTypes.includes(listingType);

/**
 * The date a capacity check actually uses: a `perDateCap` listing keeps the
 * booking's date, and a `dateLessCap` listing drops it. Its rows carry no
 * booking range, so a date filter never matches them. Its cap must be counted
 * as a running total instead.
 */
export const capacityDateFor = (
  listingType: ListingType,
  date: string | null | undefined,
): string | null => (countsPerDate(listingType) ? (date ?? null) : null);
