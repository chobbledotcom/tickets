import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { logActivities } from "#db/activity-log.ts";
import { lazyRef } from "#fp";
import { initSentry } from "#shared/sentry/index.ts";
import { runWithStorageConfig, uploadRaw } from "#shared/storage/index.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import {
  expectHtml,
  expectHtmlResponse,
  expectIncludesAll,
} from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withEnv } from "#test-utils/env.ts";
import { requestLines, stubFetch } from "#test-utils/fetch-stub.ts";
import { tempDir } from "#test-utils/files.ts";
import {
  getTestStoragePath,
  TEST_ENCRYPTION_KEY,
  TEST_STORAGE_ZONE,
} from "#test-utils/internal.ts";
import {
  cdnOkResponse,
  withBunnyStorageStub,
  withStorageDisabled,
} from "#test-utils/mocks.ts";
import { resetSentry, sentryRequestBody } from "#test-utils/sentry.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

const LOCAL_BACKUP_DIR = "local/";
const LOCAL_STORAGE_NOTICE =
  "This server saves backups on its own disk instead of online file storage.";
const EMPTY_BACKUPS_SECTION =
  '<section><div class="prose"><h2>Existing backups</h2></div><p><em>No backups found.</em></p></section>';
const LISTING_ERROR_SECTION =
  '<section><div class="prose"><h2>Existing backups</h2></div><p><em>Could not read the list of backups. Try again later.</em></p></section>';

const seedLocalBackupFile = async (
  root: string,
  filename: string,
  bytes: Uint8Array = new Uint8Array([1, 1, 1]),
): Promise<void> => {
  await Deno.mkdir(`${root}/${LOCAL_BACKUP_DIR}`, { recursive: true });
  await Deno.writeFile(`${root}/${LOCAL_BACKUP_DIR}${filename}`, bytes);
};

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

    it("hides the backup path and shows a subdued local storage notice", async () => {
      const localDir = getTestStoragePath();
      expect(localDir).not.toBeNull();
      await expectHtml(await adminGet("/admin/backup"), {
        contains: [
          `<p><em>${LOCAL_STORAGE_NOTICE}</em></p>`,
          EMPTY_BACKUPS_SECTION,
        ],
        notContains: [LOCAL_BACKUP_DIR, localDir as string, "storage zone"],
        status: 200,
      });
    });

    it("lists and downloads from Bunny storage when LOCAL_STORAGE_PATH is also set", async () => {
      using tmpDir = tempDir();
      const bunnyFile = "backup-2024-01-15T12-30-00-000Z.zip";
      const localOnlyFile = "backup-2023-01-01T00-00-00-000Z.zip";
      await seedLocalBackupFile(tmpDir.path, bunnyFile, new Uint8Array([1, 1]));
      await seedLocalBackupFile(tmpDir.path, localOnlyFile);
      using _env = withEnv({ LOCAL_STORAGE_PATH: tmpDir.path });
      const [getListUrl, setListUrl] = lazyRef<string>(() => "");
      await withBunnyStorageStub(
        (url) => {
          if (url.endsWith("/")) {
            setListUrl(url);
            return Response.json([{ Length: 2048, ObjectName: bunnyFile }]);
          }
          return url.endsWith(`/${bunnyFile}`)
            ? new Response(new Uint8Array([9, 8, 7]))
            : new Response("File not found", { status: 404 });
        },
        async () => {
          await expectHtml(await adminGet("/admin/backup"), {
            contains: [
              "2024-01-15T12-30-00-000Z",
              `/admin/backup/download/${bunnyFile}`,
            ],
            notContains: [
              "2023-01-01T00-00-00-000Z",
              tmpDir.path,
              LOCAL_BACKUP_DIR,
              TEST_STORAGE_ZONE.zoneName,
              LOCAL_STORAGE_NOTICE,
            ],
            status: 200,
          });
          expect(getListUrl()).toBe(
            `https://storage.bunnycdn.com/${TEST_STORAGE_ZONE.zoneName}/${LOCAL_BACKUP_DIR}`,
          );
          const download = await adminGet(
            `/admin/backup/download/${bunnyFile}`,
          );
          expect(download.status).toBe(200);
          expect(new Uint8Array(await download.arrayBuffer())).toEqual(
            new Uint8Array([9, 8, 7]),
          );
          const localOnly = await adminGet(
            `/admin/backup/download/${localOnlyFile}`,
          );
          expect(localOnly.status).toBe(404);
        },
      );
    });

    it("hides internal paths on a listing failure and forwards the raw error to Sentry", async () => {
      using _env = withEnv({
        LOCAL_STORAGE_PATH: undefined,
        SENTRY_URL: "https://abc123@bugs.example.test/2",
        TEST_EXPECT_ERROR: "1",
      });
      await initSentry();
      const fetchStub = stubFetch((input) =>
        String(input).includes("storage.bunnycdn.com")
          ? new Response("Server Error", { status: 500 })
          : new Response("{}", { status: 200 }),
      );
      try {
        await runWithStorageConfig(TEST_STORAGE_ZONE, async () => {
          await expectHtml(await adminGet("/admin/backup"), {
            contains: [
              TEST_ENCRYPTION_KEY,
              "deno task restore",
              LISTING_ERROR_SECTION,
            ],
            notContains: [
              "No backups found",
              LOCAL_BACKUP_DIR,
              TEST_STORAGE_ZONE.zoneName,
              "HTTP 500",
            ],
            status: 200,
          });
        });
        expectIncludesAll(sentryRequestBody(fetchStub.calls), [
          "E_STORAGE_LIST",
          "backup listing",
          `Storage listing for ${LOCAL_BACKUP_DIR} failed: HTTP 500`,
        ]);
      } finally {
        fetchStub.restore();
        resetSentry();
      }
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

    it("explains when storage is not configured", async () => {
      await withStorageDisabled(async () => {
        const { response } = await adminFormPost("/admin/backup/create");
        await expectFlashRedirect(
          "/admin/backup",
          "Storage is not configured. Backups require Bunny CDN or local storage to be enabled.",
          false,
        )(response);
      });
    });

    const upload = expect.stringMatching(/^PUT .*\/backup-[\dTZ-]+\.zip$/);
    const backupStorageCalls = async (
      message: string,
      ...replies: Parameters<typeof stubFetch>
    ): Promise<string[]> => {
      using _env = withEnv({ TEST_EXPECT_ERROR: "1" });
      using storage = stubFetch(...replies);
      const { response } = await runWithStorageConfig(TEST_STORAGE_ZONE, () =>
        adminFormPost("/admin/backup/create"),
      );
      await expectFlashRedirect("/admin/backup", message, false)(response);
      return requestLines(storage);
    };

    it("reports a failed upload without the private path, a retry or a list request", async () => {
      const calls = await backupStorageCalls(
        "Could not save the backup. Check your storage and try again.",
        new Error("Private upload path"),
      );
      expect(calls).toEqual([upload]);
    });

    it("confirms one saved backup when the list of old backups fails", async () => {
      const calls = await backupStorageCalls(
        "Backup saved. We could not check which old backups to remove.",
        cdnOkResponse(),
        new Response("Private backup folder", { status: 500 }),
      );
      expect(calls).toEqual([
        upload,
        `GET https://storage.bunnycdn.com/${TEST_STORAGE_ZONE.zoneName}/${LOCAL_BACKUP_DIR}`,
      ]);
    });

    it("lists only valid backup files", async () => {
      await uploadRaw(new Uint8Array(0), `${LOCAL_BACKUP_DIR}backup-stale.tmp`);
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

describeWithEnv("server (admin backup env priority)", { db: true }, () => {
  it("reads Bunny env credentials ahead of LOCAL_STORAGE_PATH without a scoped override", async () => {
    using tmpDir = tempDir();
    const bunnyFile = "backup-2025-02-01T09-00-00-000Z.zip";
    await seedLocalBackupFile(
      tmpDir.path,
      "backup-2023-01-01T00-00-00-000Z.zip",
    );
    using _env = withEnv({
      LOCAL_STORAGE_PATH: tmpDir.path,
      STORAGE_ZONE_KEY: "env-key",
      STORAGE_ZONE_NAME: "env-zone",
    });
    using fetchStub = stubFetch(() =>
      Response.json([{ Length: 512, ObjectName: bunnyFile }]),
    );
    await expectHtml(await adminGet("/admin/backup"), {
      contains: [bunnyFile],
      notContains: [
        "2023-01-01T00-00-00-000Z",
        "env-zone",
        LOCAL_STORAGE_NOTICE,
      ],
      status: 200,
    });
    expect(String(fetchStub.calls[0]?.args[0])).toBe(
      `https://storage.bunnycdn.com/env-zone/${LOCAL_BACKUP_DIR}`,
    );
  });
});
