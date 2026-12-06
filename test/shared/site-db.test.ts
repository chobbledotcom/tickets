import { type Client, createClient } from "@libsql/client";
import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { type Stub, stub } from "@std/testing/mock";
import { sql } from "#db/sql.ts";
import {
  hasSiteDbCredentials,
  readSiteSetting,
  siteDbApi,
  withSiteDb,
} from "#shared/site-db.ts";
import {
  getSubrequestUsage,
  runWithSubrequestBudget,
  withSubrequestAllowance,
} from "#shared/subrequest-budget.ts";

/** Build an in-memory libsql client seeded with a settings table. */
const seededClient = async (rows: [string, string][]): Promise<Client> => {
  const client = createClient({ url: ":memory:" });
  await client.execute(
    sql`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)`,
  );
  for (const [key, value] of rows) {
    await client.execute(
      sql`INSERT INTO settings (key, value) VALUES (${key}, ${value})`,
    );
  }
  return client;
};

describe("hasSiteDbCredentials", () => {
  it("true only when both URL and token are present", () => {
    expect(hasSiteDbCredentials({ dbToken: "t", dbUrl: "libsql://u" })).toBe(
      true,
    );
    expect(hasSiteDbCredentials({ dbToken: "", dbUrl: "libsql://u" })).toBe(
      false,
    );
    expect(hasSiteDbCredentials({ dbToken: "t", dbUrl: "" })).toBe(false);
    expect(hasSiteDbCredentials({ dbToken: "", dbUrl: "" })).toBe(false);
  });
});

describe("withSiteDb", () => {
  it("returns an error without ever connecting when URL is empty", async () => {
    const createStub = stub(siteDbApi, "createClient");
    try {
      const result = await withSiteDb({ dbToken: "t", dbUrl: "" }, () =>
        Promise.resolve("unused"),
      );
      expect(result).toEqual({
        error: "No database URL for this site",
        ok: false,
      });
      expect(createStub.calls.length).toBe(0);
    } finally {
      createStub.restore();
    }
  });

  it("returns an error when opening the connection throws", async () => {
    const createStub = stub(siteDbApi, "createClient", () => {
      throw new Error("connect boom");
    });
    try {
      const result = await withSiteDb(
        { dbToken: "t", dbUrl: "libsql://x" },
        () => Promise.resolve("unused"),
      );
      expect(result).toEqual({ error: "connect boom", ok: false });
    } finally {
      createStub.restore();
    }
  });

  it("closes the client after a successful read", async () => {
    const client = await seededClient([]);
    let closes = 0;
    const close = client.close.bind(client);
    const closeStub = stub(client, "close", () => {
      closes++;
    });
    const createStub = stub(siteDbApi, "createClient", () => client);
    try {
      expect(
        await withSiteDb({ dbToken: "token", dbUrl: "libsql://site" }, () =>
          Promise.resolve("read"),
        ),
      ).toEqual({ ok: true, value: "read" });
      expect(closes).toBe(1);
    } finally {
      createStub.restore();
      closeStub.restore();
      close();
    }
  });
});

describe("readSiteSetting", () => {
  let client: Client;
  let createStub: Stub;

  beforeEach(async () => {
    client = await seededClient([
      ["current_script_version", "2026-06-19T12:00:00Z"],
    ]);
    createStub = stub(siteDbApi, "createClient", () => client);
  });

  afterEach(() => {
    createStub.restore();
    client.close();
  });

  it("returns the stored value for a present key", async () => {
    const result = await readSiteSetting(
      { dbToken: "t", dbUrl: "libsql://u" },
      "current_script_version",
    );
    expect(result).toEqual({ ok: true, value: "2026-06-19T12:00:00Z" });
  });

  it("counts a child database read against the shared request budget", async () => {
    await runWithSubrequestBudget(async () => {
      await readSiteSetting(
        { dbToken: "t", dbUrl: "libsql://u" },
        "current_script_version",
      );
      expect(getSubrequestUsage()).toEqual({
        database: 1,
        external: 0,
        total: 1,
      });
    });
  });

  it("names a child database read blocked by the request budget", async () => {
    const result = await runWithSubrequestBudget(() =>
      withSubrequestAllowance({ database: 0, external: 0, total: 0 }, () =>
        readSiteSetting(
          { dbToken: "t", dbUrl: "libsql://u" },
          "current_script_version",
        ),
      ),
    );
    expect(result).toEqual({
      error:
        "Subrequest allowance exceeded: 1 database + 0 external calls. Blocked database operation: child site statement",
      ok: false,
    });
  });

  it("connects with the site's read-only URL and token", async () => {
    await readSiteSetting(
      { dbToken: "ro-token", dbUrl: "libsql://site.example" },
      "current_script_version",
    );
    expect(createStub.calls[0]!.args).toEqual([
      "libsql://site.example",
      "ro-token",
    ]);
  });

  it("returns null for a missing key", async () => {
    const result = await readSiteSetting(
      { dbToken: "t", dbUrl: "libsql://u" },
      "does_not_exist",
    );
    expect(result).toEqual({ ok: true, value: null });
  });
});
