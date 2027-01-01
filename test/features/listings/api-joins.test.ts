/** Direct unit tests for the listing join preparation and persistence
 *  extracted from api.ts. The API integration tests in api/regressions.test.ts
 *  exercise the full request path; these test the extracted functions
 *  directly so mutation testing has a mirror for api-listing-joins.ts. */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import type { BlindIndex } from "#crypto/sealed.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { listingGroups } from "#db/groups/table.ts";
import { setListingGroups } from "#db/groups.ts";
import { listingChildren } from "#db/listing-parents.ts";
import { listingDayPricesPart } from "#db/listing-prices.ts";
import { getListingWithCount } from "#db/listings/records.ts";
import { records, rowValuesOf } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { listingAttributeOptions } from "#features/attributes/db.ts";
import { bodyToUpdateInput } from "#features/listings/api-body.ts";
import {
  type PreparedListingJoins,
  persistListingJoins,
  prepareChildEdges,
  prepareListingJoins,
} from "#features/listings/api-joins.ts";
import { t } from "#i18n";
import { refusalText } from "#shared/param-faults.ts";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { errorResult, okResult } from "#shared/result.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { assertJson } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestAttribute,
  createTestAttributeOption,
} from "#test-utils/db-helpers/attributes.ts";
import {
  createGroupWithMember,
  createHiddenPackageGroup,
  createHiddenPackagePair,
  createTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { testListingInput } from "#test-utils/factories.ts";
import {
  linkedParentChild,
  parentAndChild,
} from "#test-utils/listing-parents/helpers.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { apiRequest } from "#test-utils/session.ts";
import { enableFeature } from "#test-utils/settings.ts";
import type { ListingWithCount } from "#types";

const getListingDayPrices = (listingId: number) =>
  readTestPart(listingDayPricesPart(listingId));

const baseInput = (
  overrides: Parameters<typeof testListingInput>[0] = {},
): ReturnType<typeof testListingInput> & {
  slug: string;
  slugIndex: BlindIndex;
} => {
  const { groupIds, ...rest } = overrides;
  return {
    ...testListingInput({ name: "Test listing", ...rest }),
    ...(groupIds !== undefined ? { groupIds } : {}),
    slug: "test-listing",
    slugIndex: "test-listing-index" as BlindIndex,
  };
};

/** The join fields a persist test varies. Attribute options and day prices stay
 * out of the record, so the write skips both. */
type JoinWrite = {
  childEdges: PreparedListingJoins["childEdges"];
  groupIds?: number[];
};

/** Run one join write for `listingId` with only the fields under test set.
 * `before` changes the row in the same transaction, so the write must validate
 * against the new row rather than the row it read earlier. */
const persistJoins = (
  listingId: number,
  joins: JoinWrite,
  before?: (tx: TxScope) => Promise<unknown>,
): Promise<void> =>
  withTransaction(async (tx) => {
    await before?.(tx);
    await persistListingJoins(tx, listingId, {
      attributeOptionIds: undefined,
      childEdges: joins.childEdges,
      dayPrices: undefined,
      groupIds: joins.groupIds,
    });
  });

/** A row change that breaks a stored standard/standard edge: which side the
 * change hits, the message the write must raise, and the column the rollback
 * leaves alone. */
type StaleEdgeCase = {
  broken: "child" | "parent";
  message: string;
  name: string;
  read: (row: ListingWithCount) => string | number;
  statement: (ids: { child: number; parent: number }) => SqlStatement;
  unchanged: string | number;
};

const staleEdgeCases: readonly StaleEdgeCase[] = [
  {
    broken: "child",
    message: "listings_table.children_err_child_daily",
    name: "rejects a stale incoming edge after the child becomes daily",
    read: (row) => row.listingType,
    statement: ({ child }) =>
      sql`UPDATE listings SET listing_type = 'daily' WHERE id = ${child}`,
    unchanged: "standard",
  },
  {
    broken: "parent",
    message: "listings_table.children_err_parent_renewal",
    name: "rejects a stale outgoing edge after the parent becomes a renewal",
    read: (row) => row.monthsPerUnit,
    statement: ({ parent }) =>
      sql`UPDATE listings SET months_per_unit = 1 WHERE id = ${parent}`,
    unchanged: 0,
  },
];

/** Run an unrelated update through the API body parser the way the route
 * does: an owner session and a body without join fields. Returns the merged
 * input and the row the update read. */
const unrelatedUpdateInput = async (
  listingId: number,
): Promise<{ input: ListingInput; resolved: ListingWithCount }> => {
  const resolved = await getListingWithCount(listingId);
  if (!resolved) throw new Error(`no listing ${listingId} in the database`);
  const result = await withOwnerRole(() =>
    bodyToUpdateInput({ description: "Unrelated edit" }, resolved),
  );
  if (!result.ok) throw new Error(refusalText(result.error));
  return { input: result.value, resolved };
};

describeWithEnv("api-listing-joins", { db: true }, () => {
  it("an update that omits attribute_option_ids carries undefined, not a stored snapshot", async () => {
    // persistListingJoins skips the link write for an undefined selection, so
    // an unrelated update must carry undefined — never the links re-read and
    // rewritten, which a lagging read would turn into a stale restore.
    const listing = await createTestListing({ name: "Snapshot" });
    const { input } = await unrelatedUpdateInput(listing.id);
    expect(input.attributeOptionIds).toStrictEqual(undefined);
  });

  it("refuses option ids that do not exist when the links are written", async () => {
    // The existence check shares the link write's transaction, so an option
    // deleted between the request's parse and the write cannot leave an
    // orphan id: the refusal rolls the whole write back.
    const listing = await createTestListing({ name: "Race" });
    await withTransaction(async (tx) => {
      await expect(
        persistListingJoins(tx, listing.id, {
          attributeOptionIds: [424_242],
          childEdges: null,
          dayPrices: undefined,
          groupIds: undefined,
        }),
      ).rejects.toThrow(
        "attribute_option_ids must name options that a listing can select",
      );
    });
    expect(await listingAttributeOptions.getIds(listing.id)).toEqual([]);
  });

  it("an update that omits group_ids carries undefined, not a stored snapshot", async () => {
    // persistListingJoins skips the link write for an undefined set, so an
    // unrelated update must carry undefined. A stored snapshot would make the
    // write rewrite the membership, and a lagging read would restore a stale
    // set. The validators still need the stored set, so it travels beside the
    // submitted one as wouldBeGroupIds.
    const group = await createTestGroup({ name: "Snapshot group" });
    const listing = await createTestListing({
      groupIds: [group.id],
      name: "Group snapshot",
    });
    const { input } = await unrelatedUpdateInput(listing.id);
    expect(input.groupIds).toStrictEqual(undefined);
    expect(input.wouldBeGroupIds).toEqual([group.id]);
  });

  it("a membership change made after an omitted-group_ids read survives the write", async () => {
    // The route reads the stored membership while it parses the body and
    // writes the joins inside the row write's transaction. A membership
    // change that lands in between must survive an update that omits
    // group_ids.
    const group = await createTestGroup({ name: "Early group" });
    const latecomer = await createTestGroup({ name: "Late group" });
    const listing = await createTestListing({
      groupIds: [group.id],
      name: "Concurrent groups",
    });
    const { input } = await unrelatedUpdateInput(listing.id);

    // Another operator's save adds a group after the update read its
    // membership.
    await setListingGroups(listing.id, [group.id, latecomer.id]);

    await withTransaction(async (tx) => {
      await persistListingJoins(tx, listing.id, prepareListingJoins(input));
    });

    expect(await listingGroups.getIds(listing.id)).toEqual([
      group.id,
      latecomer.id,
    ]);
  });

  it("refuses a pay-more change when the preserved membership gained a package", async () => {
    // The route reads the stored membership while it parses the body. Another
    // operator's save can add a package in between. This write enables
    // pay-what-you-want and preserves the membership, so the transaction must
    // refuse it the way it refuses a submitted set.
    const group = await createTestGroup({
      isPackage: true,
      name: "Late package",
    });
    const listing = await createTestListing({ name: "Late package member" });
    const resolved = await getListingWithCount(listing.id);
    if (!resolved) throw new Error(`no listing ${listing.id} in the database`);
    const result = await withOwnerRole(() =>
      bodyToUpdateInput(
        {
          can_pay_more: true,
          description: "Unrelated edit",
          max_price: 5_000,
        },
        resolved,
      ),
    );
    if (!result.ok) throw new Error(refusalText(result.error));

    // Another operator's save adds the package after this update read its
    // membership.
    await setListingGroups(listing.id, [group.id]);

    await expect(
      persistListingUpdateTx(listing.id, result.value),
    ).rejects.toThrow(
      t("error.package_member_pay_more", { name: listing.name }),
    );

    expect(await listingGroups.getIds(listing.id)).toEqual([group.id]);
    expect((await getListingWithCount(listing.id))?.canPayMore).toBe(false);
  });

  const persistListingUpdateTx = (
    listingId: number,
    value: Parameters<typeof prepareListingJoins>[0],
    joins = prepareListingJoins(value),
  ) =>
    withTransaction(async (tx) => {
      await tx.execute(
        await records.listings.updateStatement(
          listingId,
          rowValuesOf(tables.listings, value),
        ),
      );
      await persistListingJoins(tx, listingId, joins);
    });

  it("refuses child edges when the preserved membership gained a hidden package", async () => {
    // The same race with child edges: a hidden package must not gain a member
    // that gates children, whatever order the two saves land in.
    const {
      child,
      group: hiddenPackage,
      parent: listing,
    } = await createHiddenPackagePair(
      "Late hidden pkg",
      "Late hidden pkg parent",
      "Late hidden pkg child",
    );
    const resolved = await getListingWithCount(listing.id);
    if (!resolved) throw new Error(`no listing ${listing.id} in the database`);
    const result = await withOwnerRole(() =>
      bodyToUpdateInput({ description: "Unrelated edit" }, resolved),
    );
    if (!result.ok) throw new Error(refusalText(result.error));

    await setListingGroups(listing.id, [hiddenPackage.id]);

    await expect(
      persistListingUpdateTx(listing.id, result.value, {
        ...prepareListingJoins(result.value),
        childEdges: [child.id],
      }),
    ).rejects.toThrow(
      t("error.package_member_gates_children_hidden", { name: listing.name }),
    );

    expect(await listingGroups.getIds(listing.id)).toEqual([hiddenPackage.id]);
    expect(await listingChildren.getIds(listing.id)).toEqual([]);
  });

  it("child-edge validation still sees the stored groups when group_ids is omitted", async () => {
    // The hidden-package refusal proves the child-edge check reads the
    // effective set — the stored groups — not an empty one.
    const hiddenPackage = await createHiddenPackageGroup("Omitted pkg");
    const listing = await createTestListing({
      groupIds: [hiddenPackage.id],
      name: "Omitted pkg parent",
    });
    const child = await createTestListing({ name: "Omitted pkg child" });
    const { input, resolved } = await unrelatedUpdateInput(listing.id);

    const edges = await prepareChildEdges([child.id], input, resolved);

    expect(edges).toEqual(errorResult(t("error.package_gate_in_hidden")));
  });

  it("returns null child edges when child_listing_ids is omitted", async () => {
    const result = await prepareChildEdges(undefined, baseInput(), null);

    expect(result).toEqual(okResult(null));
  });

  it("accepts positive integer child_listing_ids and returns them cleaned", async () => {
    const child = await createTestListing({ name: "Valid child" });

    const result = await prepareChildEdges([child.id], baseInput(), null);

    expect(result).toEqual(okResult([child.id]));
  });

  it("rejects child edges when the listing is in a hidden package", async () => {
    const hiddenPackage = await createHiddenPackageGroup("Edge hidden pkg");
    const child = await createTestListing({ name: "Hidden pkg child" });

    const result = await prepareChildEdges(
      [child.id],
      baseInput({ groupIds: [hiddenPackage.id] }),
      null,
    );

    expect(result).toEqual(errorResult(t("error.package_gate_in_hidden")));
  });

  it("prepareListingJoins passes groupIds through from the input", async () => {
    const group = await createTestGroup({ name: "Join group" });

    expect(prepareListingJoins(baseInput({ groupIds: [group.id] }))).toEqual({
      childEdges: null,
      dayPrices: undefined,
      groupIds: [group.id],
    });
  });

  it("persistListingJoins writes group membership and child edges in one tx", async () => {
    const { parent, child } = await parentAndChild();
    const group = await createTestGroup({ name: "Persist group" });

    await persistJoins(parent.id, {
      childEdges: [child.id],
      groupIds: [group.id],
    });

    expect(await listingChildren.getIds(parent.id)).toEqual([child.id]);
    expect(await listingGroups.getIds(parent.id)).toEqual([group.id]);
  });

  it("persistListingJoins clears the membership when the input submits an empty set", async () => {
    const { listing } = await createGroupWithMember(
      "Clear group",
      "Clear member",
    );

    await persistJoins(listing.id, { childEdges: null, groupIds: [] });

    expect(await listingGroups.getIds(listing.id)).toEqual([]);
  });

  it("persistListingJoins leaves existing edges untouched when childEdges is null", async () => {
    const { parent, child } = await linkedParentChild();

    await persistJoins(parent.id, { childEdges: null });

    expect(await listingChildren.getIds(parent.id)).toEqual([child.id]);
  });

  for (const staleEdge of staleEdgeCases) {
    it(staleEdge.name, async () => {
      const { parent, child } = await linkedParentChild();
      const broken = staleEdge.broken === "child" ? child : parent;

      await expect(
        persistJoins(broken.id, { childEdges: null }, (tx) =>
          tx.execute(
            staleEdge.statement({ child: child.id, parent: parent.id }),
          ),
        ),
      ).rejects.toThrow(t(staleEdge.message, { name: broken.name }));
      const after = await getListingWithCount(broken.id);
      expect(after && staleEdge.read(after)).toBe(staleEdge.unchanged);
    });
  }

  it("persistListingJoins clears child edges when given an empty array", async () => {
    const { parent } = await linkedParentChild();

    await persistJoins(parent.id, { childEdges: [] });

    expect(await listingChildren.getIds(parent.id)).toEqual([]);
  });

  it("persistListingJoins writes day prices before edge validation", async () => {
    const parent = await createTestListing({
      customisableDays: true,
      dayPrices: { 1: 1000 },
      durationDays: 2,
      listingType: "daily",
      name: "Changing daily parent",
    });
    const child = await createTestListing({
      durationDays: 2,
      listingType: "daily",
      name: "Two-day child",
    });

    await withTransaction((tx) =>
      persistListingJoins(tx, parent.id, {
        attributeOptionIds: undefined,
        childEdges: [child.id],
        dayPrices: { 2: 1800 },
        groupIds: undefined,
      }),
    );

    expect(await getListingDayPrices(parent.id)).toEqual({ 2: 1800 });
    expect(await listingChildren.getIds(parent.id)).toEqual([child.id]);
  });

  it("an API update that omits attribute_option_ids never reads the stored links", async () => {
    await enableFeature("attributes");
    const attribute = await createTestAttribute("Guest Capacity");
    const option = await createTestAttributeOption(
      attribute.id,
      "50-500 guests",
      0,
    );
    const created = await assertJson<{ listing: { id: number } }>(
      apiRequest("/api/admin/listings", {
        body: {
          attribute_option_ids: [option.id],
          max_attendees: 1,
          name: "Stable",
        },
        method: "POST",
      }),
      201,
    );
    const listingId = created.listing.id;
    {
      using _linkRead = stub(listingAttributeOptions, "getIds", () =>
        Promise.reject(new Error("the update must not read the stored links")),
      );
      await assertJson(
        apiRequest(`/api/admin/listings/${listingId}`, {
          body: { description: "Unrelated edit" },
          method: "PUT",
        }),
        200,
      );
    }
    expect(await listingAttributeOptions.getIds(listingId)).toEqual([
      option.id,
    ]);
  });
});
