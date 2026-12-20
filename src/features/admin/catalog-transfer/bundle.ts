/**
 * Bundle import entry. Validation reads every fact before the first database
 * write. Then one transaction creates everything. One item or many follow
 * the same path.
 *
 * The write runs in a few statement batches, never one round trip per item.
 * Listings and groups insert first (RETURNING their new ids). Memberships
 * and day prices go next, then parent edges. Any failure rolls the whole
 * import back. Between the batches the write re-runs the single import's
 * guards against the transaction's state. A mid-import edit cannot land an
 * orphan row.
 */

import type { ResultSet } from "@libsql/client";
import type { BlindIndex } from "#crypto/sealed.ts";
import {
  insertedRowId,
  resultRows,
  type TxScope,
  withTransaction,
} from "#db/client.ts";
import {
  requireMembershipValidation,
  validateMembershipPairsTx,
} from "#db/groups/membership.ts";
import { newGroupValues } from "#db/groups.ts";
import { guardEdgeWriteTx } from "#db/listing-edge-write.ts";
import { requireListingChildrenPackageCheck } from "#db/listing-parents.ts";
import { syncListingPricesForIds } from "#db/listing-price-sync.ts";
import { dayCountPriceStatements } from "#db/listing-prices.ts";
import { requireCurrentRelationshipRules } from "#db/listing-relationship-validation.ts";
import { newListingValues } from "#db/listings/records.ts";
import { records } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { freshSlugs } from "#db/slug-registry.ts";
import { type SqlStatement, sql, sqlList, sqlName } from "#db/sql.ts";
import { TransactionValidationError } from "#db/transaction.ts";
import { insertingAll } from "#db/write.ts";
import { groupToMap, requiredMapValue, unique } from "#fp";
import { t } from "#i18n";
import type { CatalogBundle } from "#shared/catalog-transfer/schema.ts";
import { matchKey } from "#shared/keys.ts";
import { requireValue } from "#shared/required-value.ts";
import type { SlugWithIndex } from "#shared/slug.ts";
import type { AdminLevel } from "#types";
import {
  type BundleFailure,
  type BundlePlan,
  type BundleRef,
  describeFailure,
  siteGroupIdsOfPairs,
} from "./bundle-plan.ts";
import { siteIdsOfRefs } from "./bundle-refs.ts";
import { type BundleValidation, validateBundle } from "./bundle-validate.ts";
import {
  groupDataToInput,
  type ImportedEntity,
  nameTakenError,
} from "./import-listing.ts";
import { type ImportedMembership, membershipStatements } from "./membership.ts";

/** Refuse when a row this import links to no longer exists at write time.
 * The link tables carry no foreign key, so a vanished row can become a silent
 * orphan edge or membership. */
export const requireRowsTx = async (
  tx: TxScope,
  table: "listings" | "groups",
  ids: readonly number[],
  messageKey: string,
): Promise<void> => {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return;
  const found = resultRows<{ id: number }>(
    await tx.execute(
      sql`SELECT id FROM ${sqlName(table)} WHERE id IN (${sqlList(wanted)})`,
    ),
  );
  if (found.length !== wanted.length) {
    throw new TransactionValidationError(t(messageKey));
  }
};

/** One multi-row statement for every parent edge the bundle declares, or no
 *  statement when it declares none. */
const parentEdgeStatements = (
  edges: readonly { childId: number; parentId: number }[],
): SqlStatement[] => {
  const uniqueEdges = [
    ...new Map(
      edges.map((edge) => [`${edge.childId}/${edge.parentId}`, edge] as const),
    ).values(),
  ];
  return insertingAll(
    tables.listing_parents,
    uniqueEdges.map((edge) => ({
      childListingId: edge.childId,
      parentListingId: edge.parentId,
    })),
  );
};

const idAt = (ids: readonly number[], index: number): number =>
  requireValue(ids[index], "Inserted id missing");

/** The ids an INSERT … RETURNING batch reported, statement by statement. */
const insertedIds = (
  results: readonly ResultSet[],
  from: number,
  to: number,
): number[] => results.slice(from, to).map((result) => insertedRowId(result));

const importedByName = <Plan>(
  kind: ImportedEntity["kind"],
  plans: readonly Plan[],
  ids: readonly number[],
  nameOf: (plan: Plan) => string,
): ReadonlyMap<string, ImportedEntity> =>
  new Map(
    plans.map((plan, index) => {
      const name = nameOf(plan);
      return [matchKey(name), { id: idAt(ids, index), kind, name }] as const;
    }),
  );

const requireAvailableNames = (
  names: readonly { name: string }[],
  listings: ReadonlyMap<string, ImportedEntity>,
  groups: ReadonlyMap<string, ImportedEntity>,
): void => {
  for (const { name } of names) {
    const key = matchKey(name);
    const clash = listings.get(key) ?? groups.get(key);
    if (clash) throw new TransactionValidationError(nameTakenError(clash.name));
  }
};

/** Create every planned row in one transaction. Before the edges commit,
 *  re-run the single import's own write guards against the transaction's
 *  state. A row deleted or flipped mid-import rolls the whole import back.
 *  No orphan edge or membership remains. Returns one created entity per
 *  planned row, in plan order. */
const writeBundle = async (
  plan: BundlePlan,
  slugs: readonly SlugWithIndex<BlindIndex>[],
): Promise<ImportedEntity[]> => {
  const { edges, groupPlans, listingPlans, pairs } = plan;
  const listingCount = listingPlans.length;
  const slugAt = (index: number) =>
    requireValue(slugs[index], "Bundle slug missing");
  return withTransaction(async (tx) => {
    const listingStatements = await Promise.all(
      listingPlans.map((listingPlan, index) =>
        records.listings.insertStatement(
          newListingValues({
            ...listingPlan.input,
            ...slugAt(index),
          }),
        ),
      ),
    );
    const groupStatements = await Promise.all(
      groupPlans.map((groupPlan, index) => {
        const { slug, slugIndex } = slugAt(listingCount + index);
        return records.groups.insertStatement(
          newGroupValues(
            groupDataToInput(groupPlan.body.group, slug, slugIndex),
          ),
        );
      }),
    );
    // Names are encrypted. Read only those columns before the inserts, in
    // the same batch, so a concurrent rename cannot bypass the cached check.
    const [listingNames, groupNames, ...results] = await tx.batch([
      from(tables.listings).pick("name"),
      from(tables.groups).pick("name"),
      ...listingStatements,
      ...groupStatements,
    ]);
    const listingIds = insertedIds(results, 0, listingCount);
    const groupIds = insertedIds(results, listingCount, results.length);
    const listings = importedByName(
      "listing",
      listingPlans,
      listingIds,
      (plan) => plan.input.name,
    );
    const groups = importedByName(
      "group",
      groupPlans,
      groupIds,
      (plan) => plan.body.group.name,
    );
    for (const result of [listingNames, groupNames]) {
      requireAvailableNames(resultRows(result), listings, groups);
    }
    const idOf = (
      ref: BundleRef,
      imported: ReadonlyMap<string, ImportedEntity>,
    ): number =>
      "bundleKey" in ref
        ? requiredMapValue(imported, ref.bundleKey).id
        : ref.siteId;
    const listingIdOf = (ref: BundleRef): number => idOf(ref, listings);
    const groupIdOf = (ref: BundleRef): number => idOf(ref, groups);
    const memberships: ImportedMembership[] = pairs.map((pair) => ({
      ...pair.spec,
      groupId: groupIdOf(pair.group),
      listingId: listingIdOf(pair.listing),
    }));
    const edgeRows = edges.map((edge) => ({
      childId: listingIdOf(edge.child),
      parentId: listingIdOf(edge.parent),
    }));
    // The rows the memberships and edges link to must still exist. `listing_
    // parents` and `group_listings` carry no foreign key, so a vanished row
    // becomes a silent orphan edge or membership.
    await requireRowsTx(
      tx,
      "listings",
      unique(siteIdsOfRefs(edges.map((edge) => edge.parent))),
      "catalog_transfer.parent_missing",
    );
    await requireRowsTx(
      tx,
      "groups",
      siteGroupIdsOfPairs(pairs),
      "catalog_transfer.group_missing",
    );
    await tx.batch([
      ...listingPlans.flatMap((listingPlan, index) =>
        dayCountPriceStatements(
          idAt(listingIds, index),
          listingPlan.input.dayPrices,
        ),
      ),
      ...membershipStatements(memberships),
    ]);
    // The memberships must hold against the transaction's own state. A member
    // deleted, turned into a built-site plan, or flipped to another type after
    // the document was read rolls the whole import back. This is the same
    // recheck the single-item write runs, over exactly the pairs this import
    // creates.
    requireMembershipValidation(
      await validateMembershipPairsTx(tx)(
        memberships.map(({ groupId, listingId }) => ({ groupId, listingId })),
      ),
    );
    // Each child's edges re-run the edge write's own guards against the
    // transaction's state: parent existence, nesting, and the package
    // conflicts. The field and add-on reachability rules then run once for
    // every edge together.
    const parentIdsByChild = groupToMap(
      (edge: { childId: number; parentId: number }) => edge.childId,
      (edge) => edge.parentId,
    )(edgeRows);
    for (const [childId, parentIds] of parentIdsByChild) {
      requireListingChildrenPackageCheck(
        await guardEdgeWriteTx({
          childIds: [childId],
          contract: "parents",
          missingParentError: t("catalog_transfer.parent_missing"),
          parentIds,
          tx,
        }),
      );
    }
    // The field rules and the add-on reachability run once for every edge
    // together, against the transaction's state. The await matters: an
    // unawaited refusal can throw after this transaction commits.
    await requireCurrentRelationshipRules(tx, edgeRows);
    for (const statement of parentEdgeStatements(edgeRows)) {
      await tx.execute(statement);
    }
    await syncListingPricesForIds(listingIds, tx);
    return [...listings.values(), ...groups.values()];
  });
};

/** What one import attempt answers: every created item in plan order, or
 *  the validation's own failing items with their reasons. The caller formats
 *  the failures and picks the result shape, so one listing and an array of
 *  listings run this same path end to end. */
export type BundleOutcome =
  | { created: ImportedEntity[]; ok: true }
  | Exclude<BundleValidation, { ok: true }>;

/** The operator-facing message for a bundle that failed validation: every
 *  failing item, named, with each of its reasons. */
export const formatBundleFailures = (
  failures: readonly BundleFailure[],
): string =>
  `${t("catalog_transfer.bundle_failed")} ${failures
    .map(describeFailure)
    .join("; ")}`;

/** Validates and writes a shape-validated bundle document — one listing, one
 *  group, or many of either: every failing item and nothing, or every created
 *  item. */
export const importBundleItems = async (
  bundle: CatalogBundle,
  adminLevel: AdminLevel | undefined,
): Promise<BundleOutcome> => {
  const validation = await validateBundle(bundle, adminLevel);
  if (!validation.ok) return validation;
  const { plan } = validation;
  const slugs = await freshSlugs(
    plan.listingPlans.length + plan.groupPlans.length,
  );
  return { created: await writeBundle(plan, slugs), ok: true };
};
