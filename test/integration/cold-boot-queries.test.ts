/**
 * Locks the cold-boot database chain measured in docs/cold-start.md: warm
 * database, cold isolate — every statement of the first request is recorded
 * and the complete set asserted, so a new boot query fails loudly.
 */
import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { invalidateInitDbCache } from "#db/migrations.ts";
import { settings } from "#db/settings.ts";
import { handleRequest } from "#routes";
import {
  setBuildCommitForTest,
  setBuildTimestampForTest,
} from "#shared/update/index.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { settingsValueOrNull } from "#test-utils/migrations.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import { enablePublicSite } from "#test-utils/settings.ts";

const request = (path: string): Request =>
  new Request(`http://localhost${path}`, { headers: { host: "localhost" } });

describeWithEnv("cold-boot query chain", { db: true }, () => {
  it("discards settings from before a schema repair", async () => {
    await enablePublicSite();
    await settings.update.theme("light");
    const peer = rawDbClient();
    await peer.execute(
      "UPDATE settings SET value = 'stale' WHERE key = 'db_schema_hash'",
    );
    invalidateInitDbCache();
    using _change = aroundDbRead(
      (sql) => sql.includes("applied_migrations"),
      async (read) => {
        const result = await read();
        await peer.execute({
          args: ["dark"],
          sql: "UPDATE settings SET value = ? WHERE key = 'theme'",
        });
        return result;
      },
    );
    const response = await handleRequest(request("/"));
    expect(response.status).toBe(200);
    assertStringIncludes(await response.text(), 'data-theme="dark"');
  });

  it("a cold isolate's first request runs only the expected boot queries", async () => {
    // Behave like a deployed build so recordScriptVersion takes its real
    // steady-state path (one marker read, no writes).
    setBuildTimestampForTest("2026-01-01T00:00:00.000Z");
    setBuildCommitForTest("coldboot00");
    try {
      await enablePublicSite();
      await settings.update.theme("dark");
      // Stamp the build as an earlier isolate of this release would.
      invalidateInitDbCache();
      await (await handleRequest(request("/"))).text();
      expect(await settingsValueOrNull("current_script_commit")).toBe(
        "coldboot00",
      );

      // Now simulate the isolate dying and a fresh one booting against the
      // same database: forget the ready-client and settings caches.
      invalidateInitDbCache();
      settings.invalidateCache();

      const seen: string[] = [];
      const restore = recordQueries(seen);
      try {
        // A cold isolate must also re-run initDb for the recording client.
        invalidateInitDbCache();
        const response = await handleRequest(request("/"));
        expect(response.status).toBe(200);
        assertStringIncludes(await response.text(), 'data-theme="dark"');
      } finally {
        restore();
      }

      // The opening revision and the boot settings must share a snapshot.
      const reads = seen.filter((sql) =>
        /SELECT (key, )?value FROM settings WHERE key /.test(sql),
      );
      expect(reads).toHaveLength(1);
      expectIncludesAll(reads[0] ?? "", [
        "applied_migrations",
        "pragma_schema_version",
      ]);
      expect(seen.filter((sql) => sql.includes("CREATE TABLE")).length).toBe(0);
      expect(
        seen.filter((sql) => sql.includes("SELECT id FROM schema_migrations"))
          .length,
      ).toBe(0);

      expect(
        seen.filter((sql) => sql.includes("pragma_schema_version")),
      ).toHaveLength(2);

      // No writes at all on a steady-state cold boot.
      expect(
        seen.filter((sql) => sql.includes("INSERT") || sql.includes("UPDATE"))
          .length,
      ).toBe(0);

      expect(seen).toHaveLength(3);
    } finally {
      setBuildTimestampForTest(null);
      setBuildCommitForTest(null);
    }
  });
});
