import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import type { LineBooking } from "#db/attendee-types.ts";
import { refusedOrderUnfitListingIds } from "#db/attendees/capacity/refusal-diagnosis.ts";
import {
  execute,
  executeBatchWithResults,
  getDb,
  insertedRowId,
} from "#db/client.ts";
import { cloneGroupMembershipStatement } from "#db/groups/statements.ts";
import { newListingValues } from "#db/listings/records.ts";
import { enableQueryLog } from "#db/query-log.ts";
import { getQueryLog } from "#db/query-log-read.ts";
import { records } from "#db/record-table.ts";
import { freshSlugs } from "#db/slug-registry.ts";
import { sql } from "#db/sql.ts";
import { buildDuplicateListingInput } from "#shared/listings-actions.ts";
import { requireValue } from "#shared/required-value.ts";
import { createApi } from "#test/blackbox/api.ts";
import { inProcess } from "#test/blackbox/driver.ts";
import { createdId } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createTestGroup,
  createTwoListingsSharingOnePlace,
} from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { createTestApiKeyToken } from "#test-utils/session.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";
import { line } from "./helpers.ts";

/** The stride-batch tests for a refused order too long for one probe batch:
 * the bracket narrows over a bounded sample of prefixes, and every batch
 * re-proves the bracket ends it carries. */
describeWithEnv("db > refusedOrderUnfitListingIds", { db: true }, () => {
  /** Seventeen roomy lines whose shared group has one place: only the first
   * fits, so the bracket must narrow to the second line. One member is
   * created through the production path; the rest batch-clone its row with
   * the duplicate flow's insert statement, so the fixture stays quick
   * however many members it seeds. */
  const seventeenLinesSharingOnePlace = async (): Promise<LineBooking[]> => {
    const shared = await createTestGroup({ maxAttendees: 1 });
    const first = await createTestListing({
      groupId: shared.id,
      maxAttendees: 10,
      name: "Strided member 1",
    });
    const slugs = await freshSlugs(16);
    const clones = await Promise.all(
      slugs.map((slug, index) => {
        const clone = buildDuplicateListingInput(first, {
          ...slug,
          name: `Strided member ${index + 2}`,
        });
        return records.listings.insertStatement(newListingValues(clone));
      }),
    );
    const results = await executeBatchWithResults([
      ...clones,
      ...slugs.map(({ slugIndex }) =>
        cloneGroupMembershipStatement({
          groupSlugIndex: shared.slugIndex,
          listingSlugIndex: slugIndex,
          quantity: 1,
        }),
      ),
    ]);
    return [
      line(first.id),
      ...slugs.map((_slug, index) => line(insertedRowId(results[index]!))),
    ];
  };

  /** Run the diagnosis under a database-call budget and return what it named.
   * `calls` pins the round trips the ask actually spent inside that budget. */
  const diagnoseWithinBudget = async (
    budget: number,
    calls: number,
    lines: LineBooking[],
  ): Promise<number[]> => {
    let diagnosis: number[] | undefined;
    expect(
      await countDatabaseCalls(budget, async () => {
        diagnosis = await refusedOrderUnfitListingIds(lines);
      }),
    ).toBe(calls);
    return requireValue(diagnosis, "the diagnosis must name its answer");
  };

  it("a longer refused order narrows a bracket instead of one query per line", async () => {
    // Seventeen lines share one place. The first stride batch samples every
    // third prefix plus the bracket end, the second asks the bracket's own
    // lines: three round trips total, not one probe statement per prefix.
    const lines = await seventeenLinesSharingOnePlace();
    expect(await diagnoseWithinBudget(4, 3, lines)).toEqual([
      lines[1]!.listingId,
    ]);
  });

  it("every probe batch holds at most the stride sample plus its bracket ends", async () => {
    // One query per prefix makes the diagnostic request grow with the square
    // of the order's length, past the platform's payload limits. Every batch
    // must stay bounded at the stride sample however many lines there are —
    // the facts batch, then batches sharing one round-trip window each.
    const lines = await seventeenLinesSharingOnePlace();
    await withRequestContext(async () => {
      enableQueryLog();
      await refusedOrderUnfitListingIds(lines);
      const probeBatches = Map.groupBy(
        getQueryLog().filter((entry) => entry.sql.includes("AS fits")),
        (entry) => entry.startedAtMs,
      );
      expect(probeBatches.size).toBeGreaterThanOrEqual(2);
      for (const probes of probeBatches.values()) {
        expect(probes.length).toBeLessThanOrEqual(10);
      }
    });
  });

  it("a long order names the tipping line from stride samples alone", async () => {
    // Sixty-five alternating lines is too many for one probe batch: the
    // samples bracket the first unfit prefix (21), then narrow it over two
    // more batches — four round trips, and the twenty-first line (an `a`
    // line) is named without any batch asking one probe per line.
    const { a, b } = await twentyPlaceGroupMembers();
    const lines = Array.from({ length: 65 }, (_unused, index) =>
      line(index % 2 ? b.id : a.id),
    );

    expect(await diagnoseWithinBudget(4, 4, lines)).toEqual([a.id]);
  });

  it("a booking that consumes room between batches still names the first unfit line", async () => {
    // Each probe batch is its own snapshot. The bracket's fitting side
    // carries between batches for sampling, so a booking that consumed the
    // room after the first batch can leave an earlier line the first that
    // no longer fits — every batch must re-prove the carried bound before
    // trusting it, rather than meter its samples from a bound that booking
    // outran and name a later line. Twelve of the twenty places go, so the
    // ninth line becomes the first that does not fit, and the reset the
    // failed re-prove triggers is one billed batch: the whole interleave
    // costs exactly this many round trips.
    const { a, b, lines } = await longOrderOnGroup(65);

    // The twelve places go once the first probe batch resolves and before
    // the diagnosis sees its result.
    using _batchGate = gateDiagnosisBatches(async (call) => {
      if (call === 2) {
        await execute(
          sql`INSERT INTO listing_attendees (listing_id, attendee_id, start_at, end_at, quantity, order_token, parent_listing_id, package_group_id) VALUES (${a.id}, ${999_999}, NULL, NULL, ${12}, ${""}, 0, 0)`,
        );
      }
    });

    expect(await diagnoseWithinBudget(8, 6, lines)).toEqual([b.id]);
  });

  it("a room that moves under every batch names nothing once its batch budget spends", async () => {
    // Twelve places held on odd probe batches, nineteen on even ones: each
    // batch meets a room the batch before it misdescribed, so no batch can
    // prove an adjacent prefix pair and the whole order never fits either.
    // The fixed batch budget runs out and names no line, and the whole ask
    // stays bounded — the facts batch, the probe batches, and one occupancy
    // flip between batches. The budget itself is eight batches (the form
    // cap of 1,000 lines narrowed by the stride of 8, plus headroom).
    const { a, lines } = await longOrderOnGroup(65);

    let churnPlaces = 0;
    const holdPlaces = async (places: number): Promise<void> => {
      if (churnPlaces === 0) {
        await execute(
          sql`INSERT INTO listing_attendees (listing_id, attendee_id, start_at, end_at, quantity, order_token, parent_listing_id, package_group_id) VALUES (${a.id}, ${999_998}, NULL, NULL, ${places}, '', 0, 0)`,
        );
      } else {
        await execute(
          sql`UPDATE listing_attendees SET quantity = ${places} WHERE attendee_id = ${999_998}`,
        );
      }
      churnPlaces = places;
    };

    using _batchGate = gateDiagnosisBatches(async (call) => {
      if (call <= 8) {
        await holdPlaces(call % 2 ? 12 : 19);
      }
    });

    expect(await diagnoseWithinBudget(17, 17, lines)).toEqual([]);
  });

  it("a member that joins a new full group mid-diagnosis still names the first unfit line", async () => {
    // The probes' demands carry each line's group memberships, so a
    // membership change between batches can turn the whole answer stale —
    // without the per-batch facts re-read, the search would metre from a
    // model that misses the new cap and name a far later line. A spare
    // one-place group joins the order's two listings once the first probe
    // batch resolves; the next batch re-validates its facts inside its own
    // snapshot, voids the stale-sided one, and names the second line.
    const { a, b, lines } = await longOrderOnGroup(65);
    const fullGroupId = await createdId(
      createApi(inProcess, await createTestApiKeyToken()),
      "/api/admin/groups",
      "group",
      { max_attendees: 1, name: "Spare full group" },
    );

    using _batchGate = gateDiagnosisBatches(async (call) => {
      // The membership lands after the facts batch and before the first
      // probe batch, so that batch's own fact re-read sees it and voids the
      // stale-sided fits.
      if (call === 1) {
        await execute(
          sql`INSERT INTO group_listings (group_id, listing_id) VALUES (${fullGroupId}, ${a.id}), (${fullGroupId}, ${b.id})`,
        );
      }
    });

    expect(await diagnoseWithinBudget(6, 6, lines)).toEqual([b.id]);
  });

  it("a membership set that comes back in a different row order is the same facts", async () => {
    // The facts compare is member-by-member: two memberships deleted and
    // re-inserted reversed preserve the set, so the first probe batch's own
    // re-read must still match the model and settle the search — the extra
    // batch a false change would bill is the pin.
    const shared = await createTestGroup({
      maxAttendees: 1,
      name: "One place",
    });
    const other = await createTestGroup({
      maxAttendees: 0,
      name: "Roomy other",
    });
    const first = await createTestListing({
      groupId: shared.id,
      maxAttendees: 10,
      name: "Two-group member",
    });
    await execute(
      sql`INSERT INTO group_listings (group_id, listing_id) VALUES (${other.id}, ${first.id})`,
    );
    const second = await createTestListing({
      groupId: shared.id,
      maxAttendees: 10,
      name: "Single member",
    });
    const lines = [line(first.id), line(second.id)];

    using _batchGate = gateDiagnosisBatches(async (call) => {
      if (call === 1) {
        // The rows land in the opposite scan order; the set is unchanged.
        await execute(
          sql`DELETE FROM group_listings WHERE listing_id = ${first.id}`,
        );
        await execute(
          sql`INSERT INTO group_listings (group_id, listing_id) VALUES (${other.id}, ${first.id})`,
        );
        await execute(
          sql`INSERT INTO group_listings (group_id, listing_id) VALUES (${shared.id}, ${first.id})`,
        );
      }
    });

    expect(await diagnoseWithinBudget(5, 5, lines)).toEqual([second.id]);
  });

  it("a listing that vanishes mid-diagnosis names nothing", async () => {
    // The re-read fact rows beside each batch also answer for an order
    // listing another isolate deleted while the diagnosis ran: the probes
    // cannot demand from a listing without facts, so the answer is no
    // culprit rather than a partial guess.
    const { first, second } = await createTwoListingsSharingOnePlace();

    using _batchGate = gateDiagnosisBatches(async (call) => {
      // The delete lands after the facts batch and before the first probe
      // batch, so that batch's own fact re-read answers for the vanished
      // listing.
      if (call === 1) {
        await execute(sql`DELETE FROM listings WHERE id = ${second.id}`);
      }
    });

    expect(
      await diagnoseWithinBudget(3, 3, [line(first.id), line(second.id)]),
    ).toEqual([]);
  });

  it("an order whose first line alone busts a zero-cap listing names it", async () => {
    // A zero-cap listing makes every prefix that includes its line unfit,
    // including the first probe of the first batch — the bracket must fall
    // back to the very first line, not treat the probe before it as
    // fitting.
    const a = await createTestListing({ maxAttendees: 0 });
    const b = await createTestListing({ maxAttendees: 10 });
    const lines = [line(a.id)] as LineBooking[];
    for (let index = 1; index < 10; index++) {
      lines.push(line(b.id));
    }

    expect(await refusedOrderUnfitListingIds(lines)).toEqual([a.id]);
  });
});

/** A twenty-place group with two roomy members, so only the group cap
 * binds an order. */
const twentyPlaceGroupMembers = async (): Promise<{
  a: { id: number };
  b: { id: number };
}> => {
  const shared = await createTestGroup({ maxAttendees: 20 });
  const a = await createTestListing({
    groupId: shared.id,
    maxAttendees: 64,
  });
  const b = await createTestListing({
    groupId: shared.id,
    maxAttendees: 64,
  });
  return { a, b };
};

/** A long order on the twenty-place group — one a-line, then b-lines — long
 * enough that only the group cap binds and the probe batches explore it. */
const longOrderOnGroup = async (
  lineCount: number,
): Promise<{
  a: { id: number };
  b: { id: number };
  lines: LineBooking[];
}> => {
  const { a, b } = await twentyPlaceGroupMembers();
  const lines = [line(a.id)] as LineBooking[];
  for (let index = 1; index < lineCount; index++) {
    lines.push(line(b.id));
  }
  return { a, b, lines };
};

/** Stub the guarded client's batch calls and run `betweenBatches` after each
 * one, so a mid-diagnosis room change lands between batches deterministically.
 * Call 1 is the facts batch; every later call is one probe batch. */
const gateDiagnosisBatches = (
  betweenBatches: (call: number) => Promise<void>,
) => {
  const client = getDb();
  const realBatch = client.batch.bind(client);
  let calls = 0;
  return stub(
    client,
    "batch",
    async (
      statements: Parameters<typeof realBatch>[0],
      mode?: Parameters<typeof realBatch>[1],
    ) => {
      const results = await realBatch(statements, mode);
      calls++;
      await betweenBatches(calls);
      return results;
    },
  );
};
