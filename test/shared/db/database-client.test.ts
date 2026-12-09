import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { createDatabaseClient } from "#db/database-client.ts";
import { sql } from "#db/sql.ts";
import { emptyResultSet } from "#test-utils/db-helpers/result-set.ts";
import { withTempDir } from "#test-utils/files.ts";
import { hranaTestDatabase, hranaTestFetch } from "#test-utils/hrana.ts";

describe("primary read pipeline", () => {
  it("uses the configured HTTP URL, credentials, and encryption header", async () => {
    const requests: {
      url: string;
      method: string;
      headers: Record<string, string>;
    }[] = [];
    const remote = hranaTestFetch();
    using database = hranaTestDatabase({
      config: {
        authToken: "test-token",
        fetch: (request: Request) => {
          requests.push({
            headers: Object.fromEntries(request.headers.entries()),
            method: request.method,
            url: request.url,
          });
          return remote.fetch(request);
        },
        remoteEncryptionKey: "test-encryption-key",
        url: "libsql://pipeline.test:8443/tenant/",
      },
    });
    await database.client.batch([sql`SELECT 1`], "write");
    expect(requests).toEqual([
      {
        headers: {
          authorization: "Bearer test-token",
          "content-type": "application/json",
          "x-turso-encryption-key": "test-encryption-key",
        },
        method: "POST",
        url: "https://pipeline.test:8443/tenant/v2/pipeline",
      },
    ]);
  });

  it("reads the primary in one HTTP request even when complete batches see a stale replica", async () => {
    const remote = hranaTestFetch((_sql, _args, primary) =>
      Promise.resolve({
        ...emptyResultSet(),
        columns: ["id"],
        columnTypes: ["INTEGER"],
        rows: primary ? [{ 0: 2, id: 2, length: 1 }] : [],
      }),
    );
    const client = createDatabaseClient({
      fetch: remote.fetch,
      url: "libsql://pipeline.test",
    });
    try {
      const [result] = await client.batch(
        [sql`SELECT id FROM listings WHERE id = ${2}`],
        "write",
      );
      expect(result!.rows.map((row) => row.id)).toEqual([2]);
      expect(remote.requests).toEqual([
        ["BEGIN IMMEDIATE", "batch", "COMMIT", "close"],
      ]);
    } finally {
      client.close();
    }
  });

  it("resets a file client after lock contention so later RETURNING inserts commit", async () => {
    await withTempDir(async (dir) => {
      const client = createDatabaseClient({ url: `file:${dir}/local.db` });
      try {
        await client.execute(
          sql`CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)`,
        );
        const held = await client.transaction("write");
        try {
          await expect(
            client.execute(
              sql`INSERT INTO items (name) VALUES (${"blocked"}) RETURNING id`,
            ),
          ).rejects.toThrow(/locked|BUSY/i);
          await expect(
            client.batch(
              [sql`INSERT INTO items (name) VALUES (${"blocked-batch"})`],
              "write",
            ),
          ).rejects.toThrow(/locked|BUSY/i);
        } finally {
          await held.commit();
        }
        const inserted = await client.execute(
          sql`INSERT INTO items (name) VALUES (${"saved"}) RETURNING id`,
        );
        const id = Number(inserted.rows[0]?.id);
        const [found] = await client.batch(
          [sql`SELECT name FROM items WHERE id = ${id}`],
          "write",
        );
        expect(found?.rows.map((row) => row.name)).toEqual(["saved"]);
        await expect(
          client.execute(sql`SELECT * FROM missing_table`),
        ).rejects.toThrow(/no such table/i);
      } finally {
        client.close();
      }
    });
  });
});
