import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeEach, describe, it as test } from "@std/testing/bdd";
import { getDb } from "#db/client.ts";
import { invalidateInitDbCache, resetDatabase } from "#db/migrations.ts";
import { settings } from "#db/settings.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import { expectHtmlResponse } from "#test-utils/assertions.ts";
import { extractCsrfToken } from "#test-utils/csrf.ts";
import { createTestDb, describeWithEnv, resetDb } from "#test-utils/db.ts";
import { TEST_ADMIN_USERNAME } from "#test-utils/internal.ts";
import {
  assertSchemaEmpty,
  schemaMarkerKeys,
  settingsTableExists,
  tableExists,
} from "#test-utils/migrations.ts";
import {
  mockRequest,
  mockSetupFormRequest,
  withExpectedError,
  withMocks,
} from "#test-utils/mocks.ts";
import { recordQueries, wrapDbClient } from "#test-utils/record-queries.ts";
import { invalidateTestDbCache } from "#test-utils/test-state.ts";

describeWithEnv("server (setup)", { db: true }, () => {
  async function resetToBrandNewDatabase(): Promise<void> {
    await resetDatabase();
    invalidateTestDbCache();
    settings.invalidateCache();
    settings.setup.clearCache();
  }

  async function createEmptySettingsTable(): Promise<void> {
    await getDb().execute(
      sql`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
    );
    settings.invalidateCache();
    settings.setup.clearCache();
  }

  describe("setup routes", () => {
    describe("when setup not complete", () => {
      beforeEach(async () => {
        // Use a fresh db without setup
        resetDb();
        await createTestDb();
      });

      test("returns not-activated page for home when setup is incomplete", async () => {
        const response = await handleRequest(mockRequest("/"));
        await expectHtmlResponse(
          response,
          503,
          "This site has not been activated yet",
        );
      });

      test("the not-activated response waits for the version prefetch to settle", async () => {
        // An unactivated site never reaches loadKeys, so the pending-work
        // flush must settle the prefetch before the 503 goes out (the edge
        // runtime kills queries that outlive the response).
        await resetToBrandNewDatabase();

        const real = getDb();
        let release = (): void => {};
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        const holdProbe = async (statement: SqlStatement) => {
          await released;
          return real.execute(statement);
        };
        const restore = wrapDbClient({
          batch: () => {},
          execute: (statement) =>
            statement.sql.startsWith("SELECT value FROM settings")
              ? holdProbe(statement)
              : null,
        });
        try {
          let settled = false;
          const inFlight = (async () => {
            const response = await handleRequest(mockRequest("/"));
            settled = true;
            return response;
          })();
          await new Promise((resolve) => setTimeout(resolve, 50));
          expect(settled).toBe(false);
          release();
          await expectHtmlResponse(
            await inFlight,
            503,
            "This site has not been activated yet",
          );
        } finally {
          release();
          restore();
        }
      });

      test("does not probe the settings version before setup bootstraps the schema", async () => {
        // On a setup path the settings table may not exist yet, and the
        // request cache would share a still-pending probe failure with the
        // loadKeys read that renders the page.
        await resetToBrandNewDatabase();

        const seen: string[] = [];
        const restore = recordQueries(seen);
        try {
          const response = await handleRequest(mockRequest("/setup/"));
          expect(response.status).toBe(200);
        } finally {
          restore();
        }

        const schemaBootstrap = seen.findIndex((sql) =>
          sql.includes("CREATE TABLE"),
        );
        expect(schemaBootstrap).toBeGreaterThan(-1);
        expect(
          seen
            .slice(0, schemaBootstrap)
            .filter((sql) => sql.startsWith("SELECT value FROM settings")),
        ).toEqual([]);
      });

      test("returns not-activated page without bootstrapping a missing settings table", async () => {
        await resetToBrandNewDatabase();

        const response = await handleRequest(mockRequest("/"));
        const html = await expectHtmlResponse(
          response,
          503,
          "This site has not been activated yet",
        );
        assert(!html.includes('http-equiv="refresh"'));

        expect(await settingsTableExists()).toBe(false);
      });

      test("returns not-activated page without bootstrapping an empty settings table", async () => {
        await resetToBrandNewDatabase();
        await createEmptySettingsTable();

        const response = await handleRequest(mockRequest("/"));
        await expectHtmlResponse(
          response,
          503,
          "This site has not been activated yet",
        );

        await assertSchemaEmpty();
      });

      test("returns not-activated page for admin when setup is incomplete", async () => {
        const response = await handleRequest(mockRequest("/admin/"));
        await expectHtmlResponse(
          response,
          503,
          "This site has not been activated yet",
        );
      });

      test("health check still works", async () => {
        const response = await handleRequest(mockRequest("/health"));
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("Up :)");
      });

      test("health check works without a settings table", async () => {
        await resetToBrandNewDatabase();

        const response = await handleRequest(mockRequest("/health"));
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("Up :)");
        expect(await settingsTableExists()).toBe(false);
      });

      test("static assets work without a settings table", async () => {
        await resetToBrandNewDatabase();

        const response = await handleRequest(mockRequest("/style.css"));

        expect(response.status).toBe(200);
        assertStringIncludes(
          response.headers.get("content-type") ?? "",
          "text/css",
        );
        expect(await settingsTableExists()).toBe(false);
      });

      test("custom.css is served as a stylesheet, not the HTML system page", async () => {
        // The layout links /custom.css on the not-activated page itself, so the
        // asset must stay text/css even before setup — an HTML fallback trips
        // the browser's strict MIME check.
        const response = await handleRequest(mockRequest("/custom.css"));

        assertStringIncludes(
          response.headers.get("content-type") ?? "",
          "text/css",
        );
        assert(
          !(response.headers.get("content-type") ?? "").includes("text/html"),
        );
        expect(await response.text()).toBe("");
      });

      test("health and static assets work when settings DB cannot be read", async () => {
        const { stub } = await import("@std/testing/mock");
        const executeStub = stub(getDb(), "execute", () =>
          Promise.reject(new Error("db unavailable")),
        );

        try {
          const health = await handleRequest(mockRequest("/health"));
          expect(health.status).toBe(200);
          expect(await health.text()).toBe("Up :)");

          const response = await handleRequest(mockRequest("/style.css"));
          expect(response.status).toBe(200);
          assertStringIncludes(
            response.headers.get("content-type") ?? "",
            "text/css",
          );
        } finally {
          executeStub.restore();
        }
      });

      test("returns the temporary status page when settings DB cannot be read", async () => {
        const { stub } = await import("@std/testing/mock");
        // Drop the per-isolate "ready" cache so initDb really runs and the
        // generic DB failure propagates through initializeDatabaseForPath.
        invalidateInitDbCache();
        const executeStub = stub(getDb(), "execute", () =>
          Promise.reject(new Error("db unavailable")),
        );

        try {
          await withExpectedError(async () => {
            const response = await handleRequest(mockRequest("/"));
            await expectHtmlResponse(
              response,
              503,
              "Temporary error",
              "status.bunny.net",
            );
          });
        } finally {
          executeStub.restore();
        }
      });

      test("GET /setup/ bootstraps a database with no settings table", async () => {
        await resetToBrandNewDatabase();

        const response = await handleRequest(mockRequest("/setup/"));

        await expectHtmlResponse(response, 200, "Initial setup");
        expect(await settingsTableExists()).toBe(true);
      });

      test("GET /setup/ bootstraps an empty settings table with schema markers", async () => {
        await resetToBrandNewDatabase();
        await createEmptySettingsTable();

        const response = await handleRequest(mockRequest("/setup/"));

        await expectHtmlResponse(response, 200, "Initial setup");
        expect(await settingsTableExists()).toBe(true);
        expect(await tableExists("listings")).toBe(true);
        expect(await schemaMarkerKeys()).toEqual([
          "db_schema_hash",
          "latest_db_update",
        ]);
      });

      test("POST /setup/ returns 503 when completeSetup fails", async () => {
        const { stub } = await import("@std/testing/mock");
        const { settings } = await import("#db/settings.ts");

        const getResponse = await handleRequest(mockRequest("/setup/"));
        const csrfToken = extractCsrfToken(await getResponse.text());

        await withExpectedError(async () => {
          await withMocks(
            () => ({
              mockCompleteSetup: stub(settings.setup, "complete", () =>
                Promise.reject(new Error("Database error")),
              ),
              mockConsoleError: stub(console, "error", () => {}),
            }),
            async () => {
              const response = await handleRequest(
                mockSetupFormRequest(
                  {
                    adminPassword: "mypassword123",
                    adminPasswordConfirm: "mypassword123",
                    adminUsername: TEST_ADMIN_USERNAME,
                    country: "GB",
                  },
                  csrfToken as string,
                ),
              );
              await expectHtmlResponse(response, 503, "Temporary error");
            },
          );
        });
      });
    });
  });
});
