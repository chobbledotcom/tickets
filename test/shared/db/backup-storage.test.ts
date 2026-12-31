import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  backupDir,
  backupKey,
  backupLeaf,
  backupTimestamp,
  dbName,
  isBackupLeaf,
  isBackupPath,
  isRemoteDatabase,
  parseBackupTime,
  pruneOldBackups,
} from "#features/backups/storage.ts";
import { listFiles, uploadRaw } from "#shared/storage/index.ts";
import { setDeleteOverride } from "#shared/test-overrides.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";
import { tempDir } from "#test-utils/files.ts";

describeWithEnv("backup storage", { db: true }, () => {
  describe("dbName", () => {
    it("returns 'local' for in-memory databases", () => {
      using _env = withEnv({ DB_URL: ":memory:" });
      expect(dbName()).toBe("local");
    });

    it("extracts name from libsql:// URL", () => {
      using _env = withEnv({
        DB_URL:
          "libsql://01KFXBFGMADR58XZ2PBX7HCB5Y-tickets-spencer.lite.bunnydb.net/",
      });
      expect(dbName()).toBe("tickets-spencer");
    });

    it("uses full first segment for Turso URLs (db-name and org are both unique identity)", () => {
      using _env = withEnv({
        DB_URL: "https://my-site-myorg.turso.io",
      });
      expect(dbName()).toBe("my-site-myorg");
    });

    it("drops only the part before the first dash", () => {
      using _env = withEnv({ DB_URL: "libsql://a-tickets.lite.bunnydb.net" });
      expect(dbName()).toBe("tickets");
    });

    it("returns full hostname segment when no dash", () => {
      using _env = withEnv({ DB_URL: "libsql://standalone.turso.io" });
      expect(dbName()).toBe("standalone");
    });

    it("returns 'local' for invalid URLs", () => {
      using _env = withEnv({ DB_URL: "not-a-url" });
      expect(dbName()).toBe("local");
    });

    it("names a database from an explicitly passed URL (another instance)", () => {
      expect(dbName("libsql://01ABC-client-acme.lite.bunnydb.net/")).toBe(
        "client-acme",
      );
    });

    it("files a parseable local file: URL under 'local'", () => {
      // An empty name would put backups under a bare "/" folder.
      expect(dbName("file:database.db")).toBe("local");
    });

    it("keeps the full first segment for hosts it does not recognise", () => {
      // Only Bunny's lite hostnames carry a UUID prefix to drop. Stripping
      // the first dashed part from other hosts would file distinct databases
      // in one folder — "alpha-db" and "beta-db" must not both become "db".
      expect(dbName("https://alpha-db.example.com")).toBe("alpha-db");
      expect(dbName("https://beta-db.example.com")).toBe("beta-db");
    });

    it("keeps the full first segment for a Bunny hostname outside the lite shape", () => {
      // Only {uuid}-{name}.lite.bunnydb.net addresses carry a UUID prefix;
      // any other Bunny-owned hostname must not lose its first dashed part.
      expect(dbName("libsql://alpha-db.bunnydb.net")).toBe("alpha-db");
    });

    it("returns the full segment for a Bunny hostname with no dash", () => {
      expect(dbName("libsql://tickets.lite.bunnydb.net")).toBe("tickets");
    });
  });

  describe("backupDir", () => {
    it("defaults to the current DB's folder", () => {
      // An in-memory DB_URL makes dbName() fall back to "local".
      using _env = withEnv({ DB_URL: ":memory:" });
      expect(backupDir()).toBe("local/");
    });

    it("scopes to a named database when given one", () => {
      expect(backupDir(dbName("libsql://client-acme-myorg.turso.io"))).toBe(
        "client-acme-myorg/",
      );
    });

    it("a name that extends another is a distinct folder, not a prefix", () => {
      // The exact bug this scheme prevents: "tickets" must not be a string
      // prefix that swallows "tickets-spencer". As folders, the "/" boundary
      // keeps them separate.
      expect(backupDir("tickets")).toBe("tickets/");
      expect(backupDir("tickets-spencer")).toBe("tickets-spencer/");
      expect(
        backupDir("tickets-spencer").startsWith(backupDir("tickets")),
      ).toBe(false);
    });
  });

  describe("backupLeaf / backupKey / backupTimestamp", () => {
    it("backupLeaf names the file with .zip extension, no folder", () => {
      expect(backupLeaf("2024-01-15T12-30-00-000Z")).toBe(
        "backup-2024-01-15T12-30-00-000Z.zip",
      );
    });

    it("backupKey nests the leaf inside the current DB's folder", () => {
      // An in-memory DB_URL makes dbName() return "local".
      using _env = withEnv({ DB_URL: ":memory:" });
      expect(backupKey("2024-01-15T12-30-00-000Z")).toBe(
        "local/backup-2024-01-15T12-30-00-000Z.zip",
      );
    });

    it("backupKey scopes to a named database when given one", () => {
      expect(backupKey("2024-01-15T12-30-00-000Z", "client-acme")).toBe(
        "client-acme/backup-2024-01-15T12-30-00-000Z.zip",
      );
    });

    it("returns ISO-like timestamp with dashes", () => {
      expect(backupTimestamp()).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/,
      );
    });
  });

  describe("isBackupLeaf / isBackupPath", () => {
    const leaf = backupLeaf(backupTimestamp(new Date("2024-01-15T12:30:00Z")));

    it("isBackupLeaf accepts an exact backup leaf", () => {
      expect(isBackupLeaf(leaf)).toBe(true);
    });

    it("isBackupLeaf rejects non-backup or malformed leaves", () => {
      expect(isBackupLeaf("restore-pending-abc.zip")).toBe(false);
      expect(isBackupLeaf("backup-not-a-date.zip")).toBe(false);
      expect(isBackupLeaf("notes.txt")).toBe(false);
    });

    it("isBackupLeaf rejects anything carrying a path separator", () => {
      // The download route relies on this to refuse traversal payloads.
      expect(isBackupLeaf(`local/${leaf}`)).toBe(false);
      expect(isBackupLeaf(`../${leaf}`)).toBe(false);
    });

    it("isBackupPath matches a backup by its leaf, ignoring the folder", () => {
      expect(
        isBackupPath(backupKey(backupTimestamp(), "tickets-spencer")),
      ).toBe(true);
      expect(isBackupPath("local/restore-pending-abc.zip")).toBe(false);
      expect(isBackupPath("local/notes.txt")).toBe(false);
    });
  });

  describe("parseBackupTime", () => {
    it("round-trips a key produced by backupKey/backupTimestamp", () => {
      const when = new Date("2024-01-15T12:30:00.000Z");
      const filename = backupKey(backupTimestamp(when));
      expect(parseBackupTime(filename)).toBe(when.getTime());
    });

    it("returns null for filenames that are not backups", () => {
      expect(parseBackupTime("image.png")).toBeNull();
      expect(parseBackupTime("local/backup-not-a-date.zip")).toBeNull();
    });

    it("returns null when the digits form an impossible date", () => {
      expect(
        parseBackupTime("local/backup-2024-13-45T99-99-99-999Z.zip"),
      ).toBeNull();
    });
  });

  describe("pruneOldBackups", () => {
    const seed = (when: Date) =>
      uploadRaw(new Uint8Array([1]), backupKey(backupTimestamp(when)));

    it("removes the oldest backups beyond the keep count, ignoring non-backup files", async () => {
      using tmpDir = tempDir();
      using _env = withEnv({ LOCAL_STORAGE_PATH: tmpDir.path });
      const d1 = new Date("2024-01-01T00:00:00Z");
      const d2 = new Date("2024-02-01T00:00:00Z");
      const d3 = new Date("2024-03-01T00:00:00Z");
      await seed(d1);
      await seed(d2);
      await seed(d3);
      // A non-backup file in the same folder is ignored entirely.
      await uploadRaw(new Uint8Array([1]), `${backupDir()}notes.txt`);

      const removed = await pruneOldBackups(2);

      expect(removed).toEqual([backupKey(backupTimestamp(d1))]);

      const remaining = await listFiles(backupDir());
      expect(remaining).toEqual([
        backupKey(backupTimestamp(d2)),
        backupKey(backupTimestamp(d3)),
        `${backupDir()}notes.txt`,
      ]);
    });

    it("keeps everything when the count is within the limit", async () => {
      using tmpDir = tempDir();
      using _env = withEnv({ LOCAL_STORAGE_PATH: tmpDir.path });
      await seed(new Date("2024-01-01T00:00:00Z"));
      const removed = await pruneOldBackups(5);
      expect(removed).toEqual([]);
    });

    it("never throws when a delete fails, returning no removed files", async () => {
      using tmpDir = tempDir();
      using _env = withEnv({ LOCAL_STORAGE_PATH: tmpDir.path });
      await seed(new Date("2024-01-01T00:00:00Z"));
      await seed(new Date("2024-02-01T00:00:00Z"));
      setDeleteOverride(new Error("forced delete failure"));
      try {
        const removed = await pruneOldBackups(0);
        expect(removed).toEqual([]);
      } finally {
        setDeleteOverride(null);
      }
      // Both backups survive the failed purge attempt.
      const remaining = await listFiles(backupDir());
      expect(remaining).toHaveLength(2);
    });
  });

  describe("isRemoteDatabase", () => {
    it("returns false for local URLs", () => {
      expect(isRemoteDatabase()).toBe(false);
    });

    it("returns true for libsql:// URLs", () => {
      using _env = withEnv({ DB_URL: "libsql://db.turso.io" });
      expect(isRemoteDatabase()).toBe(true);
    });

    it("returns true for https:// URLs", () => {
      using _env = withEnv({ DB_URL: "https://db.turso.io" });
      expect(isRemoteDatabase()).toBe(true);
    });
  });
});
