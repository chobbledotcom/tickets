/**
 * Claiming pooled sites for plan buyers. The claim is a single conditional
 * UPDATE guarded by `assignable`, so two racing requests for the same site
 * cannot both win. The check-then-claim pair runs in one write transaction,
 * so two racing notification runs for the same buyer cannot take a site each.
 */

import type { BuiltSite } from "#db/built-sites/types.ts";
import { builtSites, requireBuiltSiteByIdPrimary } from "#db/built-sites.ts";
import { execute, withTransaction } from "#db/client.ts";
import { projectPageRows } from "#db/fill-together.ts";
import { type Expr, equal, plus, valued } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlList,
  typedSql,
} from "#db/sql.ts";
import { update } from "#db/write.ts";
import { mapMapValues } from "#shared/fp-records.ts";
import { firstOf } from "#shared/required-value.ts";

/** One statement over a buyer's site assignments: the select list and the
 * trailing clause vary, the attendee and the listing filter do not. */
export const buyerAssignmentStatement = (
  { select, tail = sql`` }: { select: SqlStatement; tail?: SqlStatement },
  attendeeId: number,
  listingIds: readonly number[],
): SqlStatement => sql`SELECT ${select} FROM built_sites
     WHERE assigned_attendee_id = ${attendeeId}
       AND assigned_listing_id IN (${sqlList(listingIds)})${tail}`;

/** A read scoped to one buyer's plan listings. */
type BuyerPlanRead<Result> = (
  attendeeId: number,
  listingIds: readonly number[],
) => Result;

type SiteAssignment = {
  assigned_attendee_id: number;
  assigned_listing_id: number;
};

/** A statement scoped to one buyer's plan listings. */
export type BuyerPlanStatement = BuyerPlanRead<SqlStatement>;

/** Curry the buyer-assignment statement over its select list and tail. */
export const buyerAssignmentStatementFor =
  (parts: { select: SqlStatement; tail?: SqlStatement }): BuyerPlanStatement =>
  (attendeeId, listingIds) =>
    buyerAssignmentStatement(parts, attendeeId, listingIds);

export const assignedBuiltSiteExistsStatement: BuyerPlanStatement =
  buyerAssignmentStatementFor({ select: sql`1`, tail: sql` LIMIT 1` });

export const hasAssignedBuiltSite: BuyerPlanRead<Promise<boolean>> = async (
  attendeeId,
  listingIds,
) => {
  const exists = assignedBuiltSiteExistsStatement(attendeeId, listingIds);
  return (await execute(exists)).rows.length > 0;
};

/** Sales and assignments cover the same buyers and plans. */
export const buyerPlanPart =
  <Row, Value>(
    select: (buyers: SqlStatement, plans: SqlStatement) => SqlStatement,
    project: (rows: Row[]) => Value,
  ) =>
  (attendeeIds: readonly number[], listingIds: readonly number[]) =>
    projectPageRows(
      attendeeIds.length && listingIds.length
        ? typedSql<RowsStatement<Row>>(
            select(sqlList(attendeeIds), sqlList(listingIds)),
          )
        : null,
      project,
    );

/** The caller checks each assignment against that buyer's own plan rows. */
export const assignedSiteListingsPart = buyerPlanPart(
  (buyers, plans) =>
    sql`SELECT assigned_attendee_id, assigned_listing_id FROM built_sites
        WHERE assigned_attendee_id IN (${buyers})
          AND assigned_listing_id IN (${plans})`,
  (rows: SiteAssignment[]) =>
    mapMapValues(
      Map.groupBy(rows, (row) => row.assigned_attendee_id),
      (sites) => new Set(sites.map((site) => site.assigned_listing_id)),
    ),
);

/** The claim as one statement: it takes the first still-assignable candidate,
 * in the pool order the caller passes. It also bumps the blob revision so a
 * concurrent whole-row write cannot land a stale copy over the assignment.
 * One statement however large the pool, so the assignment transaction never
 * grows chatty. */
export const claimBuiltSiteStatement = (
  candidateIds: readonly number[],
  attendeeId: number,
  listingId: number,
): SqlStatement =>
  update(tables.built_sites, (site) => ({
    assignable: 0,
    assigned_attendee_id: attendeeId,
    assigned_listing_id: listingId,
    site_data_revision: plus(site.siteDataRevision, 1),
  })).where((site) => [
    equal(site.assignable, 1),
    equal(site.id, firstAssignableCandidate(candidateIds)),
  ]);

/** The id of the first candidate, in the given order, that is still
 *  assignable. */
const firstAssignableCandidate = (
  candidateIds: readonly number[],
): Expr<number> =>
  valued(sql`(
    SELECT candidate.id
      FROM json_each(${JSON.stringify(candidateIds)}) AS poolOrder
      JOIN built_sites AS candidate ON candidate.id = poolOrder.value
     WHERE candidate.assignable = 1
     ORDER BY poolOrder.key
     LIMIT 1
  )`);

/** The site a claim just won for this attendee: the row the claim statement
 * above now carries, found on any of the buyer's plan listings. A combined
 * purchase records only its first. Reads the plain assignment columns, not
 * the blob. */
export const claimedSiteIdStatement: BuyerPlanStatement =
  buyerAssignmentStatementFor({ select: sql`id` });

export type PooledSiteTake =
  | { kind: "claimed"; site: BuiltSite }
  | { kind: "served"; site: BuiltSite }
  | { kind: "empty" };

/** Check the buyer is not already served and claim one pooled site, inside
 * one write transaction. Two racing notification runs for the same buyer
 * serialize here: the first claims, and the second reads the buyer already
 * served and wins nothing. The claim takes the first still-assignable
 * candidate, so a retried transaction re-runs identically. */
export const takePooledSiteForBuyer = async (
  available: BuiltSite[],
  attendeeId: number,
  listingIds: readonly number[],
  listingIdToRecord: number,
): Promise<PooledSiteTake> => {
  // Pop order: the last entry of `available` is the first candidate.
  const candidateIds = available.map((site) => site.id).toReversed();
  const claim = await withTransaction(async (tx) => {
    /** The site the buyer holds on these listings, as this take's answer. */
    const heldSite = async <Kind extends "served" | "won">(
      kind: Kind,
      onListings: readonly number[],
    ) => {
      const claimed = await tx.execute(
        claimedSiteIdStatement(attendeeId, onListings),
      );
      const [row] = firstOf(claimed.rows, "claimed built site row is missing");
      return { kind, siteId: row.id as number };
    };
    const served = await tx.execute(
      assignedBuiltSiteExistsStatement(attendeeId, listingIds),
    );
    if (served.rows.length > 0) return heldSite("served", listingIds);
    const won = await tx.execute(
      claimBuiltSiteStatement(candidateIds, attendeeId, listingIdToRecord),
    );
    if (won.rowsAffected === 0) return null;
    return heldSite("won", [listingIdToRecord]);
  });
  if (claim === null) return { kind: "empty" };
  // Read the claimed row back from primary. A concurrent whole-row write can
  // land between the pool load and the claim, so the pool snapshot can be stale.
  const site = await requireBuiltSiteByIdPrimary(claim.siteId);
  if (claim.kind === "served") return { kind: "served", site };
  builtSites.invalidate();
  // single-assignment-ignore: removes claimed site from caller pool
  available.splice(
    available.findIndex((site) => site.id === claim.siteId),
    1,
  );
  return { kind: "claimed", site };
};
