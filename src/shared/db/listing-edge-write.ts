/**
 * The shared transaction-local guard behind both parent/child edge writers.
 * They differ only in which side is fixed and which is the submitted set. The
 * caller states which ids fill the PARENT role and which fill the CHILD role.
 *
 * One declared check list, rather than a per-writer SELECT, is what keeps the
 * two writers in step.
 */

import { resultRows, type TxScope } from "#db/client.ts";
import { inStatement } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlList } from "#db/sql.ts";
import { TransactionValidationError } from "#db/transaction.ts";
import { t } from "#i18n";
import {
  type PackageChildEdgeBlock,
  packageChildEdgeConflict,
} from "#shared/packages/membership.ts";
import { requireValue } from "#shared/required-value.ts";

/** How the guard surfaces a package conflict: the children writer returns it,
 *  the parent writer throws it (after this module reports it). */
export type EdgeWriteContract = "children" | "parents";

/** One edge-write guard: the two role id sets plus how the caller converts a
 *  package conflict. */
export type GuardEdgeWriteInput = {
  tx: TxScope;
  /** The ids on the PARENT side: the parent itself (children) or the submitted
   *  parents (parents). */
  parentIds: readonly number[];
  /** The ids on the CHILD side: the submitted children (children) or the child
   *  itself (parents). */
  childIds: readonly number[];
  /** The error when a parent-side listing no longer exists (the parents
   *  contract supplies the catalog-import-specific message). */
  missingParentError: string;
  /** Which writer this backs — decides the missing-existence message and the
   *  nesting-check precedence. */
  contract: EdgeWriteContract;
};

type EdgeState = {
  child_count: number;
  child_has_children: number;
  child_is_package_member: number;
  parent_count: number;
  parent_has_parent: number;
  parent_is_hidden_package_member: number;
};

const nestingError = (
  contract: EdgeWriteContract,
  hasParent: number,
  hasChildren: number,
  hasEdges: boolean,
): string | null => {
  if (contract === "children") {
    if (hasEdges && hasParent) {
      return t("error.parent_listing_nested");
    }
    if (hasChildren) return t("error.child_listing_nested");
    return null;
  }
  if (hasChildren) return t("error.child_listing_nested");
  // The parents contract is the catalog import. "Reload and try again" is no
  // help there. The named parent was already a child before the file was read,
  // so the fix is to change the file.
  if (hasParent) return t("error.parent_is_already_a_child");
  return null;
};

const requireExists = (
  count: number,
  expected: number,
  message: string,
): void => {
  if (count !== expected) throw new TransactionValidationError(message);
};

/** The package rows for the selected listings. */
const packageMembershipRows = (
  listings: SqlStatement,
  hiddenOnly: boolean,
): SqlStatement =>
  sql`SELECT membership.listing_id, package.hide_package_listings
           FROM group_listings AS membership
                JOIN groups AS package
                  ON package.id = membership.group_id
           WHERE membership.listing_id IN (${listings})
             AND package.is_package = 1${hiddenOnly ? sql` AND package.hide_package_listings = 1` : sql``}`;

export const edgePackageMembershipsTx = async (
  tx: TxScope,
  listingIds: readonly number[],
) => {
  const rows = resultRows<{
    listing_id: number;
    hide_package_listings: number;
  }>(await tx.execute(packageMembershipRows(sqlList(listingIds), false)));
  return {
    hidden: new Set(
      rows
        .filter((row) => row.hide_package_listings)
        .map((row) => row.listing_id),
    ),
    members: new Set(rows.map((row) => row.listing_id)),
  };
};

/** Whether any parent→child edge names one of these listings on that side of
 *  the edge. */
const edgeExists = (
  edgeColumn: "childListingId" | "parentListingId",
  listings: SqlStatement,
): SqlStatement =>
  from(tables.listing_parents)
    .where((edge) => inStatement(edge[edgeColumn], listings))
    .exists();

const listingCount = (listings: SqlStatement): SqlStatement =>
  sql`(SELECT COUNT(*) FROM listings WHERE id IN (${listings}))`;

/** The edge-state checks shared by both writers, in one SELECT. `parentIds`/`
 *  `childIds` are the role id sets; each set is bound once and its slots
 *  reused by every check that reads it, so the query never builds an empty
 *  `IN ()`. */
export const guardEdgeWriteTx = async (
  input: GuardEdgeWriteInput,
): Promise<PackageChildEdgeBlock | null> => {
  const { tx, parentIds, childIds, missingParentError, contract } = input;
  const parentSet = new Set(parentIds);
  const childSet = new Set(childIds);
  const uniqueParentIds = [...parentSet];
  const uniqueChildIds = [...childSet];
  const childSlots = sqlList(uniqueChildIds);
  const parentSlots = sqlList(uniqueParentIds);

  const state = requireValue(
    resultRows<EdgeState>(
      await tx.execute(
        sql`SELECT
          EXISTS(${packageMembershipRows(childSlots, false)}) AS child_is_package_member,
          EXISTS(${packageMembershipRows(parentSlots, true)}) AS parent_is_hidden_package_member,
          ${listingCount(childSlots)} AS child_count,
          ${listingCount(parentSlots)} AS parent_count,
          ${edgeExists("childListingId", parentSlots)} AS parent_has_parent,
          ${edgeExists("parentListingId", childSlots)} AS child_has_children`,
      ),
    )[0],
    "Edge state query returned no row",
  );

  // Existence: both the parent side and the child side must still exist. On
  // the children path the parent is fixed, while on the parents path it is the
  // submitted set. The parents path's child is always a just-created listing.
  requireExists(
    state.parent_count,
    parentSet.size,
    contract === "children" ? t("error.listing_deleted") : missingParentError,
  );
  requireExists(
    state.child_count,
    childSet.size,
    t("error.child_listing_deleted"),
  );

  // Single-level nesting: the parent side cannot already be a child, and the
  // child side cannot already be a parent. Precedence follows each writer's
  // order. A "clear the edges" save skips the parent-nesting block so a stuck
  // nested state can always be cleared.
  const nesting = nestingError(
    contract,
    state.parent_has_parent,
    state.child_has_children,
    childIds.length > 0,
  );
  if (nesting) throw new TransactionValidationError(nesting);
  // Package edge conflict. `contract === "parents"` gates the check on the
  // parent set's having edges, mirroring each writer's original call.
  return packageChildEdgeConflict(
    contract === "children" ? uniqueChildIds : uniqueParentIds,
    () => state.parent_is_hidden_package_member === 1,
    () => state.child_is_package_member === 1,
  );
};
