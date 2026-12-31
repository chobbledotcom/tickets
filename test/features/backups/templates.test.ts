import { assert, assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import {
  adminBackupPage,
  type BackupPageState,
} from "#features/backups/templates.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const mockSession = {
  adminLevel: "owner" as const,
  token: "test-token",
  userId: 1,
  wrappedDataKey: null,
};

const baseState: BackupPageState = {
  backups: [],
  createBlocked: null,
  encryptionKey: "dGVzdC1rZXktMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0",
  isRemote: true,
  listingFailed: false,
  maxBackups: 30,
  storageBackend: "bunny",
};

const LOCAL_STORAGE_NOTICE =
  "This server saves backups on its own disk instead of online file storage.";
const EMPTY_BACKUPS_SECTION =
  '<section><div class="prose"><h2>Existing backups</h2></div><p><em>No backups found.</em></p></section>';

describeWithEnv("backup template", { encryptionKey: true }, () => {
  it("renders page title", () => {
    const html = adminBackupPage(mockSession, baseState);
    expectIncludesAll(html, [
      "Database backup",
      'class="active" href="/admin/backup"',
    ]);
  });

  it("displays encryption key", () => {
    const html = adminBackupPage(mockSession, baseState);
    expectIncludesAll(html, [
      baseState.encryptionKey,
      '<section><div class="prose"><h2>Encryption key',
    ]);
  });

  it("shows local database warning when not remote", () => {
    const html = adminBackupPage(mockSession, {
      ...baseState,
      isRemote: false,
    });
    assertStringIncludes(html, "local database");
  });

  it("does not show local warning when remote", () => {
    const html = adminBackupPage(mockSession, baseState);
    assert(!html.includes("local database"));
  });

  it("shows storage not configured warning when disabled", () => {
    const html = adminBackupPage(mockSession, {
      ...baseState,
      storageBackend: "none",
    });
    assertStringIncludes(html, "Storage is not configured");
    assert(!html.includes(LOCAL_STORAGE_NOTICE));
  });

  it("shows a subdued local storage notice without paths when using local storage", () => {
    const html = adminBackupPage(mockSession, {
      ...baseState,
      storageBackend: "local",
    });
    assertStringIncludes(html, `<p><em>${LOCAL_STORAGE_NOTICE}</em></p>`);
  });

  it("shows create backup form when storage enabled", () => {
    const html = adminBackupPage(mockSession, baseState);
    expectIncludesAll(html, [
      "Create backup now",
      "/admin/backup/create",
      'class="no-bg inline"',
      'id="backup-create"',
      '<section><div class="prose"><h2>Create backup',
    ]);
  });

  it("hides the create form when storage is disabled", () => {
    const html = adminBackupPage(mockSession, {
      ...baseState,
      storageBackend: "none",
    });
    assert(!html.includes("Create backup now"));
    assertStringIncludes(html, "Restore from backup");
  });

  it("shows no backups message when list is empty", () => {
    const html = adminBackupPage(mockSession, baseState);
    assertStringIncludes(html, "No backups found");
  });

  it("renders existing backups section without a storage location line on Bunny", () => {
    const html = adminBackupPage(mockSession, baseState);
    assertStringIncludes(html, EMPTY_BACKUPS_SECTION);
    assert(!html.includes(LOCAL_STORAGE_NOTICE));
  });

  it("shows a plain listing failure message instead of an empty list", () => {
    const html = adminBackupPage(mockSession, {
      ...baseState,
      listingFailed: true,
    });
    assertStringIncludes(
      html,
      '<section><div class="prose"><h2>Existing backups</h2></div><p><em>Could not read the list of backups. Try again later.</em></p></section>',
    );
    assert(!html.includes("No backups found"));
  });

  it("replaces the create button when the dump cannot fit one request", () => {
    const html = adminBackupPage(mockSession, {
      ...baseState,
      createBlocked: { available: 43, needed: 120 },
    });
    expectIncludesAll(html, [
      "too big to back up from this page",
      "120 database calls",
      "only allows 43",
      "deno task backup",
    ]);
    assert(!html.includes("/admin/backup/create"));
  });

  it("renders backup list as table with friendly date, timestamp, and size", () => {
    const html = adminBackupPage(mockSession, {
      ...baseState,
      backups: [
        {
          filename: "backup-2024-01-15T12-00-00-000Z.zip",
          label: "Monday 15 January 2024 at 12:00 UTC",
          sizeLabel: "1MB",
          timestamp: "2024-01-15T12-00-00-000Z",
        },
      ],
    });
    expectIncludesAll(html, [
      "Monday 15 January 2024 at 12:00 UTC",
      "<code>2024-01-15T12-00-00-000Z</code>",
      "Timestamp",
      "1MB",
      "Download",
      "/admin/backup/download/backup-2024-01-15T12-00-00-000Z.zip",
    ]);
  });

  it("retention note counts backups and reports remaining capacity", () => {
    const html = adminBackupPage(mockSession, {
      ...baseState,
      backups: [
        {
          filename: "backup-2024-01-15T12-00-00-000Z.zip",
          label: "Monday 15 January 2024 at 12:00 UTC",
          sizeLabel: "1MB",
          timestamp: "2024-01-15T12-00-00-000Z",
        },
      ],
      maxBackups: 30,
    });
    expectIncludesAll(html, [
      '<div class="prose"><p>There is 1 backup',
      "There is 1 backup",
      "Up to 30 are kept",
      "29 more can be created before the oldest is purged",
    ]);
  });

  it("retention keeps the last available backup slot", () => {
    const html = adminBackupPage(mockSession, {
      ...baseState,
      backups: [
        {
          filename: "backup-2024-01-15T12-00-00-000Z.zip",
          label: "Monday 15 January 2024 at 12:00 UTC",
          sizeLabel: "1MB",
          timestamp: "2024-01-15T12-00-00-000Z",
        },
      ],
      maxBackups: 2,
    });
    assertStringIncludes(
      html,
      "1 more can be created before the oldest is purged",
    );
    assert(!html.includes("the next will purge the oldest"));
  });

  it("retention note warns the oldest is purged next when at capacity", () => {
    const entry = (n: number): BackupPageState["backups"][number] => {
      const day = String(n).padStart(2, "0");
      return {
        filename: `backup-2024-01-${day}T12-00-00-000Z.zip`,
        label: `backup ${n}`,
        sizeLabel: "1MB",
        timestamp: `2024-01-${day}T12-00-00-000Z`,
      };
    };
    const html = adminBackupPage(mockSession, {
      ...baseState,
      // newest first: oldest is the last entry
      backups: [entry(3), entry(2), entry(1)],
      maxBackups: 3,
    });
    expectIncludesAll(html, [
      "There are 3 backups",
      "the next will purge the oldest (backup 1)",
    ]);
  });

  it("shows the out-of-band restore command without a web form", () => {
    const html = adminBackupPage(mockSession, baseState);
    expectIncludesAll(html, [
      "deno task restore &lt;backup.zip&gt;",
      "large restore exceeds the edge request limit",
    ]);
    assert(!html.includes("/admin/backup/restore"));
    expectIncludesAll(html, [
      '<section><div class="prose"><h2>Restore from backup',
      'href="/admin/guide#backups"',
    ]);
  });

  it("shows error message when provided", async () => {
    const html = await withRequestContext(
      () => adminBackupPage(mockSession, baseState),
      { flash: { error: "Something went wrong" } },
    );
    expectIncludesAll(html, ["Something went wrong", "error"]);
  });

  it("shows success message when provided", async () => {
    const html = await withRequestContext(
      () => adminBackupPage(mockSession, baseState),
      { flash: { success: "Backup created" } },
    );
    expectIncludesAll(html, ["Backup created", "success"]);
  });
});
