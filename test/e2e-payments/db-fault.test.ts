/**
 * Direct tests for the scoped Money fault: a real libsql database with a
 * transfers table, exactly as the live Stripe fault scenario installs it.
 */

import { createClient } from "@libsql/client";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { sql } from "#db/sql.ts";
import {
  assertSealedReceiptResealed,
  deleteCheckoutBundles,
  REFUSE_REFUND_TRANSFERS_TRIGGER,
  refuseRefundTransfers,
  snapshotSealedOrder,
  squareLinkEndsPendingCount,
} from "#e2e/db-fault.ts";

const TRANSFERS_TABLE = `
  CREATE TABLE transfers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    amount INTEGER NOT NULL
  )
`;

const insertTransfer = async (url: string, kind: string): Promise<void> => {
  const client = createClient({ url });
  try {
    await client.execute(
      sql`INSERT INTO transfers (kind, amount) VALUES (${kind}, ${100})`,
    );
  } finally {
    client.close();
  }
};

const kindsIn = async (url: string): Promise<string[]> => {
  const client = createClient({ url });
  try {
    const rows = await client.execute(
      sql`SELECT kind FROM transfers ORDER BY id`,
    );
    return rows.rows.map((row) => String(row.kind ?? ""));
  } finally {
    client.close();
  }
};

/** A fresh file database with a transfers table, removed after the body runs. */
const withTransfersDb = async (
  body: (dbUrl: string) => Promise<void>,
): Promise<void> => {
  const dir = await Deno.makeTempDir({ prefix: "e2e-fault-" });
  try {
    const dbUrl = `file:${dir}/fault-test.db`;
    const setup = createClient({ url: dbUrl });
    try {
      await setup.execute(TRANSFERS_TABLE);
    } finally {
      setup.close();
    }
    await body(dbUrl);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
};

/** Assert a write is refused with a message matching `pattern`. */
const expectRefused = async (
  promise: Promise<unknown>,
  pattern: RegExp,
): Promise<void> => {
  try {
    await promise;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    expect(message).toMatch(pattern);
    return;
  }
  throw new Error("expected the write to be refused, but it succeeded");
};

describe("the scoped refund-transfer refusal fault", () => {
  it("refuses refund legs but leaves sales alone", async () => {
    await withTransfersDb(async (dbUrl) => {
      await insertTransfer(dbUrl, "sale");
      const fault = await refuseRefundTransfers({ dbUrl });

      await expectRefused(
        insertTransfer(dbUrl, "refund_cash"),
        /refund ledger unavailable/,
      );
      // Fee and modifier refund legs are refused too — every refund_ prefix.
      await expectRefused(insertTransfer(dbUrl, "refund_fee"), /unavailable/);
      await expectRefused(
        insertTransfer(dbUrl, "refund_modifier"),
        /unavailable/,
      );

      await fault.remove();
      await insertTransfer(dbUrl, "refund_cash");

      expect(await kindsIn(dbUrl)).toEqual(["sale", "refund_cash"]);
    });
  });

  it("drops its named trigger and is safe to remove twice", async () => {
    await withTransfersDb(async (dbUrl) => {
      const fault = await refuseRefundTransfers({ dbUrl });
      await fault.remove();
      // The second remove must neither throw nor disturb the database.
      await fault.remove();

      const check = createClient({ url: dbUrl });
      try {
        const triggers = await check.execute(
          sql`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = ${REFUSE_REFUND_TRANSFERS_TRIGGER}`,
        );
        expect(triggers.rows).toEqual([]);
      } finally {
        check.close();
      }
      // Removal really restored refund writes.
      await insertTransfer(dbUrl, "refund_cash");
      expect(await kindsIn(dbUrl)).toEqual(["refund_cash"]);
    });
  });
});

const SEALED_TABLES = [
  `CREATE TABLE checkout_bundles (
    token_index TEXT PRIMARY KEY,
    wrapped_key TEXT NOT NULL,
    sealed TEXT NOT NULL,
    created_at TEXT NOT NULL,
    session_index TEXT
  )`,
  `CREATE TABLE sumup_checkouts (
    reference_index TEXT PRIMARY KEY,
    wrapped_key TEXT NOT NULL,
    metadata TEXT NOT NULL,
    sumup_id TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE square_link_ends (
    order_id TEXT PRIMARY KEY,
    state TEXT NOT NULL
  )`,
];

const withSealedDb = async (
  body: (
    dbUrl: string,
    client: ReturnType<typeof createClient>,
  ) => Promise<void>,
): Promise<void> => {
  const dir = await Deno.makeTempDir({ prefix: "e2e-sealed-" });
  try {
    const dbUrl = `file:${dir}/sealed-test.db`;
    const client = createClient({ url: dbUrl });
    try {
      for (const ddl of SEALED_TABLES) await client.execute(ddl);
      await body(dbUrl, client);
    } finally {
      client.close();
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
};

describe("sealed checkout inspection and fault helpers", () => {
  it("snapshots checkout_bundles, deletes them, and counts pending square_link_ends", async () => {
    await withSealedDb(async (dbUrl, client) => {
      await expect(
        snapshotSealedOrder({ dbUrl }, "checkout_bundles"),
      ).rejects.toThrow(
        /expected 1 sealed order row in checkout_bundles, found 0/,
      );

      await client.execute(
        sql`INSERT INTO checkout_bundles (token_index, wrapped_key, sealed, created_at, session_index)
            VALUES (${"tok-1"}, ${"wrap-1"}, ${"cipher-before-long-payload"}, ${"2026-12-05T00:00:00Z"}, ${"sess-1"})`,
      );
      const snap = await snapshotSealedOrder({ dbUrl }, "checkout_bundles");
      expect(snap).toEqual({
        carrier: "checkout_bundles",
        ciphertext: "cipher-before-long-payload",
        key: "tok-1",
        sessionIndex: "sess-1",
      });

      expect(await deleteCheckoutBundles({ dbUrl })).toBe(1);
      expect(await deleteCheckoutBundles({ dbUrl })).toBe(0);

      await client.execute(
        sql`INSERT INTO square_link_ends (order_id, state) VALUES (${"o1"}, ${"pending"})`,
      );
      await client.execute(
        sql`INSERT INTO square_link_ends (order_id, state) VALUES (${"o2"}, ${"gone"})`,
      );
      expect(await squareLinkEndsPendingCount({ dbUrl })).toBe(1);
    });
  });

  it("snapshots sumup_checkouts and handles null session_index", async () => {
    await withSealedDb(async (dbUrl, client) => {
      await client.execute(
        sql`INSERT INTO sumup_checkouts (reference_index, wrapped_key, metadata, created_at)
            VALUES (${"ref-1"}, ${"wrap-1"}, ${"enc-sumup-order-payload"}, ${"2026-12-05T00:00:00Z"})`,
      );
      const snap = await snapshotSealedOrder({ dbUrl }, "sumup_checkouts");
      expect(snap).toEqual({
        carrier: "sumup_checkouts",
        ciphertext: "enc-sumup-order-payload",
        key: "ref-1",
        sessionIndex: null,
      });

      await client.execute(
        sql`INSERT INTO checkout_bundles (token_index, wrapped_key, sealed, created_at, session_index)
            VALUES (${"tok-null"}, ${"wrap-1"}, ${"cipher"}, ${"2026-12-05T00:00:00Z"}, ${null})`,
      );
      const nullSnap = await snapshotSealedOrder({ dbUrl }, "checkout_bundles");
      expect(nullSnap.sessionIndex).toBe(null);

      await client.execute(
        sql`INSERT INTO checkout_bundles (token_index, wrapped_key, sealed, created_at, session_index)
            VALUES (${"tok-dup"}, ${"wrap-2"}, ${"cipher-2"}, ${"2026-12-05T00:00:00Z"}, ${null})`,
      );
      await expect(
        snapshotSealedOrder({ dbUrl }, "checkout_bundles"),
      ).rejects.toThrow(
        /expected 1 sealed order row in checkout_bundles, found 2/,
      );
    });
  });

  it("verifies sealed receipt resealing and rejects leaks, mismatches, or unchanged rows", () => {
    const before = {
      carrier: "checkout_bundles" as const,
      ciphertext: "enc-v1-long-payload-with-many-fields-1234567890",
      key: "tok-1",
      sessionIndex: null,
    };
    const after = {
      carrier: "checkout_bundles" as const,
      ciphertext: "enc-v1-short-receipt",
      key: "tok-1",
      sessionIndex: null,
    };

    expect(() =>
      assertSealedReceiptResealed(before, after, ["buyer@example.test", ""]),
    ).not.toThrow();

    expect(() =>
      assertSealedReceiptResealed(before, { ...after, key: "tok-2" }, []),
    ).toThrow(/identity changed/);

    expect(() =>
      assertSealedReceiptResealed(
        before,
        { ...after, carrier: "sumup_checkouts" },
        [],
      ),
    ).toThrow(/identity changed/);

    expect(() =>
      assertSealedReceiptResealed(
        { ...before, ciphertext: "contains buyer@example.test in clear" },
        after,
        ["buyer@example.test"],
      ),
    ).toThrow(/leaked/);

    expect(() =>
      assertSealedReceiptResealed(
        before,
        { ...after, ciphertext: "leaks secret-answer" },
        ["secret-answer"],
      ),
    ).toThrow(/leaked/);

    expect(() => assertSealedReceiptResealed(before, before, [])).toThrow(
      /not resealed/,
    );

    expect(() =>
      assertSealedReceiptResealed(
        before,
        { ...after, ciphertext: `${before.ciphertext}-longer` },
        [],
      ),
    ).toThrow(/did not shrink/);
  });
});
