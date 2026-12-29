import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { withTransaction } from "#db/client.ts";
import { linkTableSide, selfLinkTableSides } from "#db/link-table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";

import { describeWithEnv } from "#test-utils/db.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { countDatabaseCalls } from "#test-utils/subrequest-budget.ts";

// Exercised through a real link table so the SQL runs against the schema's
// unique (key, value) index — the constraint the factory's dedupe protects.
const byUser = linkTableSide(tables.user_logistics_agents, "userId", "agentId");
const byAgent = linkTableSide(
  tables.user_logistics_agents,
  "agentId",
  "userId",
);

// One table links several kinds of record. Each side pins its own kind.
const byListing = linkTableSide(
  tables.attribute_option_links,
  "entityId",
  "optionId",
  { pinned: { entityType: "listing" } },
);
const byStockItem = linkTableSide(
  tables.attribute_option_links,
  "entityId",
  "optionId",
  { pinned: { entityType: "stock_item" } },
);

// A listing's children and its parents are both listings, so this table is
// read from both ends of the same id.
const edges = selfLinkTableSides(
  tables.listing_parents,
  "parentListingId",
  "childListingId",
);

/** Count the database calls `work` makes with a request's memory switched on,
 * the way a real request runs. */
const callsInOneRequest = (
  limit: number,
  work: () => Promise<unknown>,
): Promise<number> =>
  withRequestContext(async () => countDatabaseCalls(limit, work));

/** Execute one PagePart's reads sequentially without importing fill-together. */
const runPart = async <T>(part: {
  reads: readonly { run: () => Promise<void> }[];
  rows: () => T | Promise<T>;
}): Promise<T> => {
  for (const read of part.reads) await read.run();
  return await part.rows();
};

describeWithEnv("db link-table", { db: true }, () => {
  it("getIds returns [] when the key has no links", async () => {
    expect(await byUser.getIds(99)).toEqual([]);
  });

  it("primeLinks answers linked ids without a query", async () => {
    const calls = await callsInOneRequest(0, async () => {
      byUser.primeLinks(new Map([[1, [9, 7]]]));
      expect(await byUser.getIds(1)).toEqual([9, 7]);
    });
    expect(calls).toBe(0);
  });

  it("idsByKeyPart primes missing and empty keys and skips cached hits", async () => {
    await byUser.setIds(1, [5, 3]);
    const calls = await callsInOneRequest(2, async () => {
      const first = await runPart(byUser.idsByKeyPart([1, 2]));
      expect(first).toEqual(
        new Map([
          [1, [3, 5]],
          [2, []],
        ]),
      );
      expect(await byUser.getIds(2)).toEqual([]);
      const second = await runPart(byUser.idsByKeyPart([1, 2]));
      expect(second).toEqual(first);
      const third = await runPart(byUser.idsByKeyPart([1, 3]));
      expect(third).toEqual(
        new Map([
          [1, [3, 5]],
          [3, []],
        ]),
      );
    });
    expect(calls).toBe(2);
  });

  it("idsByKeyPart supports subquery filters and primeForKeys seeds empty keys", async () => {
    await byUser.setIds(1, [4]);
    const subquery = from(tables.user_logistics_agents)
      .where({ agentId: 4 })
      .values((row) => row.userId);
    const calls = await callsInOneRequest(1, async () => {
      const links = await runPart(byUser.idsByKeyPart(subquery));
      expect(links).toEqual(new Map([[1, [4]]]));
      byUser.primeForKeys([1, 99], links);
      expect(await byUser.getIds(99)).toEqual([]);
    });
    expect(calls).toBe(1);
  });

  const expectEdgePair = async (
    actual: ReadonlyMap<number, { pointedAtBy: number[]; pointsAt: number[] }>,
    keys: readonly number[],
  ) => {
    const expected = new Map<
      number,
      { pointedAtBy: number[]; pointsAt: number[] }
    >([
      [1, { pointedAtBy: [], pointsAt: [3] }],
      [3, { pointedAtBy: [1], pointsAt: [] }],
      [9, { pointedAtBy: [], pointsAt: [] }],
    ]);
    expect(actual).toEqual(new Map(keys.map((k) => [k, expected.get(k)])));
    expect(await edges.pointsAt.getIds(1)).toEqual([3]);
    expect(await edges.pointedAtBy.getIds(3)).toEqual([1]);
  };

  it("bothPart primes both directions for array and subquery filters", async () => {
    await edges.pointsAt.setIds(1, [3]);
    const subquery = from(tables.listing_parents)
      .where({ childListingId: 3 })
      .values((row) => row.parentListingId);
    const calls = await callsInOneRequest(2, async () => {
      const first = await runPart(edges.bothPart([1, 3, 9]));
      await expectEdgePair(first, [1, 3, 9]);
      expect(await edges.pointsAt.getIds(9)).toEqual([]);
      const side = await runPart(edges.pointsAt.idsByKeyPart([1]));
      expect(side).toEqual(new Map([[1, [3]]]));
      const sub = await runPart(edges.bothPart(subquery));
      await expectEdgePair(sub, [1, 3]);
      edges.primeBothForKeys([1, 42], sub);
      expect(await edges.pointedAtBy.getIds(42)).toEqual([]);
    });
    expect(calls).toBe(2);
  });

  it("idsPart returns one key's linked ids from cache", async () => {
    await byUser.setIds(1, [7, 4]);
    const calls = await callsInOneRequest(1, async () => {
      const first = await runPart(byUser.idsPart(1));
      expect(first).toEqual([4, 7]);
      const second = await runPart(byUser.idsPart(1));
      expect(second).toEqual([4, 7]);
    });
    expect(calls).toBe(1);
  });

  it("getIdsByKeys buckets links and seeds unlinked keys", async () => {
    await byUser.setIds(1, [5, 3]);
    await byUser.setIds(2, [4]);
    expect(await byUser.getIdsByKeys([2, 3, 1])).toEqual(
      new Map([
        [2, [4]],
        [3, []],
        [1, [3, 5]],
      ]),
    );
  });

  it("getIdsByKeys dedupes keys and short-circuits an empty list", async () => {
    await byUser.setIds(1, [2]);
    expect(await byUser.getIdsByKeys([1, 1])).toEqual(new Map([[1, [2]]]));
    expect(await byUser.getIdsByKeys([])).toEqual(new Map());
  });

  it("setIds stores the set; getIds reads it back ascending", async () => {
    await byUser.setIds(1, [3, 1, 2]);
    expect(await byUser.getIds(1)).toEqual([1, 2, 3]);
  });

  it("setIds dedupes repeated ids", async () => {
    await byUser.setIds(1, [5, 5, 7]);
    expect(await byUser.getIds(1)).toEqual([5, 7]);
  });

  it("setIds replaces the previous set", async () => {
    await byUser.setIds(1, [1, 2, 3]);
    await byUser.setIds(1, [9]);
    expect(await byUser.getIds(1)).toEqual([9]);
  });

  it("setIds with [] clears every link for the key", async () => {
    await byUser.setIds(1, [1, 2]);
    await byUser.setIds(1, []);
    expect(await byUser.getIds(1)).toEqual([]);
  });

  it("the reverse side reads the same rows from the other column", async () => {
    await byUser.setIds(1, [4]);
    await byUser.setIds(2, [4]);
    expect(await byAgent.getIds(4)).toEqual([1, 2]);
  });

  it("setIdsTx replaces the set inside a caller's transaction", async () => {
    await byUser.setIds(1, [1, 2]);
    await withTransaction((tx) => byUser.setIdsTx(tx, 1, [8, 8, 6]));
    expect(await byUser.getIds(1)).toEqual([6, 8]);
  });

  it("setIdsTx with [] only deletes", async () => {
    await byUser.setIds(1, [1]);
    await withTransaction((tx) => byUser.setIdsTx(tx, 1, []));
    expect(await byUser.getIds(1)).toEqual([]);
  });

  it("setIdsTx rolls back with the surrounding transaction", async () => {
    await byUser.setIds(1, [1, 2]);
    await expect(
      withTransaction(async (tx) => {
        await byUser.setIdsTx(tx, 1, [9]);
        throw new Error("abort");
      }),
    ).rejects.toThrow("abort");
    expect(await byUser.getIds(1)).toEqual([1, 2]);
  });

  it("getIds on a transaction sees earlier transaction writes, ascending", async () => {
    await withTransaction(async (tx) => {
      await byUser.setIdsTx(tx, 1, [9, 3, 7]);
      expect(await byUser.getIds(1, tx)).toEqual([3, 7, 9]);
    });
  });

  it("getIdsByKeys on a transaction reads the transaction's own writes", async () => {
    await byUser.setIds(1, [2]);
    await withTransaction(async (tx) => {
      await byUser.setIdsTx(tx, 2, [1]);
      expect(await byUser.getIdsByKeys([1, 2], tx)).toEqual(
        new Map([
          [1, [2]],
          [2, [1]],
        ]),
      );
    });
  });

  it("clear removes every row for the key", async () => {
    await byUser.setIds(1, [4, 5]);
    await byUser.setIds(2, [4]);
    await byAgent.removeAll(4);
    expect(await byUser.getIds(1)).toEqual([5]);
    expect(await byUser.getIds(2)).toEqual([]);
  });

  describe("both directions of a self-linking table", () => {
    it("each side reads its own direction, ascending", async () => {
      await edges.pointsAt.setIds(1, [7, 3]);
      await edges.pointsAt.setIds(2, [3]);

      expect(await edges.pointsAt.getIds(1)).toEqual([3, 7]);
      expect(await edges.pointedAtBy.getIds(3)).toEqual([1, 2]);
    });

    it("asking both ways round about one record costs a single read", async () => {
      await edges.pointsAt.setIds(1, [3]);
      await edges.pointedAtBy.setIds(1, [4]);

      const both = await callsInOneRequest(1, async () => {
        expect(await edges.pointsAt.getIds(1)).toEqual([3]);
        expect(await edges.pointedAtBy.getIds(1)).toEqual([4]);
      });

      expect(both).toBe(1);
    });

    it("asking both ways round at once costs a single read", async () => {
      await edges.pointsAt.setIds(1, [3]);
      await edges.pointsAt.setIds(2, [3]);

      const both = await callsInOneRequest(1, async () => {
        const [children, parents] = await Promise.all([
          edges.pointsAt.getIdsByKeys([1, 2, 3]),
          edges.pointedAtBy.getIdsByKeys([1, 2, 3]),
        ]);
        expect(children).toEqual(
          new Map([
            [1, [3]],
            [2, [3]],
            [3, []],
          ]),
        );
        expect(parents).toEqual(
          new Map([
            [1, []],
            [2, []],
            [3, [1, 2]],
          ]),
        );
      });

      expect(both).toBe(1);
    });

    it("a record nobody links to comes back empty both ways", async () => {
      await edges.pointsAt.setIds(1, [3]);

      expect(await edges.pointsAt.getIdsByKeys([9])).toEqual(
        new Map([[9, []]]),
      );
      expect(await edges.pointedAtBy.getIdsByKeys([9])).toEqual(
        new Map([[9, []]]),
      );
    });

    it("primeBoth seeds both directions without a read", async () => {
      const calls = await callsInOneRequest(0, async () => {
        edges.primeBoth(
          new Map([
            [1, { pointedAtBy: [], pointsAt: [3] }],
            [3, { pointedAtBy: [1], pointsAt: [] }],
          ]),
        );
        expect(await edges.pointsAt.getIds(1)).toEqual([3]);
        expect(await edges.pointedAtBy.getIds(3)).toEqual([1]);
      });
      expect(calls).toBe(0);
    });

    it("a single direction side cannot be primed", () => {
      expect(() => edges.pointsAt.primeLinks(new Map())).toThrow(
        "This link table side cannot be primed",
      );
    });

    it("an empty list of records reads nothing at all", async () => {
      const calls = await callsInOneRequest(0, async () => {
        expect(await edges.pointsAt.getIdsByKeys([])).toEqual(new Map());
        expect(await edges.pointedAtBy.getIdsByKeys([])).toEqual(new Map());
      });

      expect(calls).toBe(0);
    });

    it("a write makes the next read fetch again", async () => {
      await edges.pointsAt.setIds(1, [3]);
      await withRequestContext(async () => {
        expect(await edges.pointedAtBy.getIds(3)).toEqual([1]);
        await edges.pointsAt.setIds(2, [3]);
        expect(await edges.pointedAtBy.getIds(3)).toEqual([1, 2]);
      });
    });
  });

  it("a write makes a plain side's next read fetch again", async () => {
    await byUser.setIds(1, [3]);
    await withRequestContext(async () => {
      expect(await byAgent.getIds(3)).toEqual([1]);
      await byUser.setIds(2, [3]);
      expect(await byAgent.getIds(3)).toEqual([1, 2]);
    });
  });

  describe("a side that pins the kind of its key", () => {
    /** The value ids of keys 1 and 2 on each side. */
    const linksOfBothKinds = async () => ({
      listing: await byListing.getIdsByKeys([1, 2]),
      stockItem: await byStockItem.getIdsByKeys([1, 2]),
    });

    const stockItemLinks = new Map([
      [1, [5, 9]],
      [2, []],
    ]);

    const writes: [string, () => Promise<unknown>, number[], number[]][] = [
      ["replaces", () => byListing.setIds(1, [4]), [4], []],
      ["clears", () => byListing.removeAll(1), [], []],
      [
        "copies",
        () =>
          withTransaction((tx) =>
            tx.execute(byListing.copyLinksStatement(1, 2)),
          ),
        [5, 6],
        [5, 6],
      ],
      [
        "reads and writes in a transaction",
        () =>
          withTransaction(async (tx) =>
            byListing.setIdsTx(tx, 2, await byListing.getIds(1, tx)),
          ),
        [5, 6],
        [5, 6],
      ],
    ];

    for (const [verb, write, first, second] of writes) {
      it(`${verb} only the rows of its own kind`, async () => {
        await byListing.setIds(1, [5, 6]);
        await byStockItem.setIds(1, [5, 9]);

        await write();

        expect(await linksOfBothKinds()).toEqual({
          listing: new Map([
            [1, first],
            [2, second],
          ]),
          stockItem: stockItemLinks,
        });
      });
    }
  });
});
