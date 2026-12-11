import { assert, assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import {
  adminBackupPage,
  type BackupPageState,
} from "#templates/admin/settings/backups.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

const mockSession = {
  adminLevel: "owner" as const,
  token: "test-token",
  userId: 1,
  wrappedDataKey: null,
};

const baseState: BackupPageState = {
  backupFolder: "my-site/",
  backups: [],
  createBlocked: null,
  encryptionKey: "dGVzdC1rZXktMTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0",
  isRemote: true,
  listingError: null,
  maxBackups: 30,
  storageEnabled: true,
  storageZone: null,
};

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
      storageEnabled: false,
    });
    assertStringIncludes(html, "Storage is not configured");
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
      storageEnabled: false,
    });
    assert(!html.includes("Create backup now"));
    assertStringIncludes(html, "Restore from backup");
  });

  it("shows no backups message when list is empty", () => {
    const html = adminBackupPage(mockSession, baseState);
    assertStringIncludes(html, "No backups found");
  });

  it("names the folder backups live in", () => {
    const html = adminBackupPage(mockSession, baseState);
    assertStringIncludes(
      html,
      "Backups for this database live in the my-site/ folder.",
    );
  });

  it("names the storage zone when one is configured", () => {
    const html = adminBackupPage(mockSession, {
      ...baseState,
      storageZone: "zone-a",
    });
    assertStringIncludes(
      html,
      "Backups for this database live in the my-site/ folder of the zone-a storage zone.",
    );
  });

  it("shows a listing failure instead of an empty list", () => {
    const html = adminBackupPage(mockSession, {
      ...baseState,
      listingError: "Storage listing for my-site/ failed: HTTP 401",
    });
    assertStringIncludes(
      html,
      "Could not read the list of backups: Storage listing for my-site/ failed: HTTP 401",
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

  it("shows error message when provided", () => {
    const html = adminBackupPage(
      mockSession,
      baseState,
      "Something went wrong",
    );
    expectIncludesAll(html, ["Something went wrong", "error"]);
  });

  it("shows success message when provided", () => {
    const html = adminBackupPage(
      mockSession,
      baseState,
      undefined,
      "Backup created",
    );
    expectIncludesAll(html, ["Backup created", "success"]);
  });
});
