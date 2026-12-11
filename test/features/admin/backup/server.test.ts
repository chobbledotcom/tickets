import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { logActivities } from "#db/activity-log.ts";
import { backupDir } from "#db/backup-storage.ts";
import { runWithStorageConfig, uploadRaw } from "#shared/storage.ts";
import {
  expectFlashRedirect,
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";
import { tempDir } from "#test-utils/files.ts";
import { TEST_STORAGE_ZONE } from "#test-utils/internal.ts";
import {
  installUrlHandler,
  withBunnyStorageStub,
  withFetchMock,
  withStorageDisabled,
} from "#test-utils/mocks.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

describeWithEnv("server (admin backup)", { db: true, storage: "local" }, () => {
  describe("GET /admin/backup", () => {
    it("shows backup details and console restore instructions", async () => {
      const response = await adminGet("/admin/backup");
      await expectHtmlResponse(
        response,
        200,
        "Database backup",
        "Encryption key",
        "deno task restore",
      );
    });

    it("highlights the backup navigation link", async () => {
      const html = await (await adminGet("/admin/backup")).text();
      assertStringIncludes(html, 'class="active" href="/admin/backup"');
    });

    it("shows the encryption key", async () => {
      const html = await (await adminGet("/admin/backup")).text();
      assertStringIncludes(
        html,
        "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
      );
    });

    it("shows storage not configured when disabled", async () => {
      await withStorageDisabled(async () => {
        const html = await (await adminGet("/admin/backup")).text();
        assertStringIncludes(html, "Storage is not configured");
      });
    });

    it("does not show the backup storage path", async () => {
      const html = await (await adminGet("/admin/backup")).text();
      assert(!html.includes(backupDir()));
      assert(!html.includes("storage zone"));
    });

    it("lists backups from Bunny storage when LOCAL_STORAGE_PATH is also set", async () => {
      using tmpDir = tempDir();
      using _env = withEnv({ LOCAL_STORAGE_PATH: tmpDir.path });
      const filename = "backup-2024-01-15T12-30-00-000Z.zip";
      await withBunnyStorageStub(
        () => Response.json([{ Length: 2048, ObjectName: filename }]),
        async () => {
          const html = await (await adminGet("/admin/backup")).text();
          expectIncludesAll(html, [
            "2024-01-15T12-30-00-000Z",
            `/admin/backup/download/${filename}`,
          ]);
          assert(!html.includes(backupDir()));
          assert(!html.includes(TEST_STORAGE_ZONE.zoneName));
        },
      );
    });

    it("shows the failure when the storage listing fails", async () => {
      await runWithStorageConfig(TEST_STORAGE_ZONE, () =>
        withFetchMock(async (originalFetch) => {
          installUrlHandler(originalFetch, (url) =>
            url.includes("storage.bunnycdn.com")
              ? Promise.reject(new Error("list failed"))
              : null,
          );
          const html = await (await adminGet("/admin/backup")).text();
          // The key and restore instructions still render, but the failure is
          // named instead of masquerading as an empty backup list.
          expectIncludesAll(html, [
            "deno task restore",
            "Could not read the list of backups: list failed",
          ]);
          assert(!html.includes("No backups found"));
          assert(!html.includes(backupDir()));
          assert(!html.includes(TEST_STORAGE_ZONE.zoneName));
        }),
      );
    });
  });

  describe("POST /admin/backup/create", () => {
    it("creates a backup", async () => {
      await createTestListing({ name: "Backup Test" });
      const { response } = await adminFormPost("/admin/backup/create");
      await expectFlashRedirect(
        "/admin/backup",
        "Database backup created",
      )(response);
    });

    it("lists only valid backup files", async () => {
      await uploadRaw(new Uint8Array(0), `${backupDir()}backup-stale.tmp`);
      await adminFormPost("/admin/backup/create");
      const html = await (await adminGet("/admin/backup")).text();
      assert(!html.includes("backup-stale.tmp"));
      assertStringIncludes(html, ".zip");
    });

    it("shows the timestamp from the stored filename", async () => {
      await adminFormPost("/admin/backup/create");
      const html = await (await adminGet("/admin/backup")).text();
      const token = html.match(
        /backup-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.zip/,
      )?.[1];
      assertStringIncludes(html, `<code>${token}</code>`);
    });

    it("shows the retention summary", async () => {
      await adminFormPost("/admin/backup/create");
      const html = await (await adminGet("/admin/backup")).text();
      expectIncludesAll(html, ["There is 1 backup", "Up to 30 are kept"]);
    });
  });

  describe("when the dump cannot fit one request", () => {
    // A page size of one makes every row past each table's first page cost a
    // read of its own, and a hundred log rows (written as ONE batch) push the
    // dump far past any request's 50-call allowance — deterministically, no
    // matter what the fixture tables hold.
    const seedOversizedDatabase = (): Promise<unknown> =>
      logActivities(
        Array.from({ length: 100 }, (_, index) => ({
          message: `filler ${index}`,
        })),
      );

    it("replaces the create button with an explanation", async () => {
      using _env = withEnv({ BACKUP_PAGE_SIZE: "1" });
      await seedOversizedDatabase();
      const html = await (await adminGet("/admin/backup")).text();
      expectIncludesAll(html, [
        "too big to back up from this page",
        "deno task backup",
      ]);
      assert(!html.includes('action="/admin/backup/create"'));
    });

    it("refuses to create a backup, with a plain explanation", async () => {
      using _env = withEnv({ BACKUP_PAGE_SIZE: "1" });
      await seedOversizedDatabase();
      const { response } = await adminFormPost("/admin/backup/create");
      await expectFlashRedirect(
        "/admin/backup",
        "This database is too big to back up from this page. Run deno task backup from a checkout of this app instead.",
        false,
      )(response);
    });
  });

  describe("GET /admin/backup/download/:filename", () => {
    it("rejects an invalid filename", async () => {
      const response = await adminGet(
        "/admin/backup/download/not-a-backup.txt",
      );
      expect(response.status).toBe(400);
      expect(await response.text()).toBe("Invalid backup filename");
    });

    it("returns 404 for a missing backup", async () => {
      const response = await adminGet(
        "/admin/backup/download/backup-2024-01-15T12-30-00-000Z.zip",
      );
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Backup file not found");
    });

    it("rejects path traversal", async () => {
      const response = await adminGet(
        "/admin/backup/download/backup-local-..%2F..%2Fetc.zip",
      );
      expect(response.status).toBe(400);
    });

    it("downloads an existing backup", async () => {
      await adminFormPost("/admin/backup/create");
      const html = await (await adminGet("/admin/backup")).text();
      const filename = html.match(
        /\/admin\/backup\/download\/(backup-[^"]+\.zip)/,
      )?.[1];

      const response = await adminGet(`/admin/backup/download/${filename}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/zip");
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
    });
  });
});
