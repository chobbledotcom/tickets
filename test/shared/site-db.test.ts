import { type Client, createClient } from "@libsql/client";
import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd";
import { type Stub, stub } from "@std/testing/mock";
import { sql } from "#db/sql.ts";
import { siteDbApi, withSiteDb } from "#shared/site-db.ts";
import {
  getSubrequestUsage,
  runWithSubrequestBudget,
  withSubrequestAllowance,
} from "#shared/subrequest-budget.ts";

describe("withSiteDb", () => {
  it("returns an error without ever connecting when URL is empty", async () => {
    using createStub = stub(siteDbApi, "createClient");
    const result = await withSiteDb({ dbToken: "t", dbUrl: "" }, () =>
      Promise.resolve("unused"),
    );
    expect(result).toEqual({
      error: "No database URL for this site",
      ok: false,
    });
    expect(createStub.calls.length).toBe(0);
  });

  it("returns an error when opening the connection throws", async () => {
    using _createStub = stub(siteDbApi, "createClient", () => {
      throw new Error("connect boom");
    });
    const result = await withSiteDb({ dbToken: "t", dbUrl: "libsql://x" }, () =>
      Promise.resolve("unused"),
    );
    expect(result).toEqual({ error: "connect boom", ok: false });
  });

  it("closes the client after a successful read", async () => {
    const client = createClient({ url: ":memory:" });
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

describe("child site queries", () => {
  let client: Client;
  let createStub: Stub;

  beforeEach(() => {
    client = createClient({ url: ":memory:" });
    createStub = stub(siteDbApi, "createClient", () => client);
  });

  afterEach(() => {
    createStub.restore();
    client.close();
  });

  const read = () =>
    withSiteDb({ dbToken: "ro-token", dbUrl: "libsql://site.example" }, (db) =>
      db.execute(sql`SELECT 1`),
    );

  it("counts a child database read against the shared request budget", async () => {
    await runWithSubrequestBudget(async () => {
      await read();
      expect(getSubrequestUsage()).toEqual({
        database: 1,
        external: 0,
        total: 1,
      });
    });
  });

  it("names a child database read blocked by the request budget", async () => {
    const result = await runWithSubrequestBudget(() =>
      withSubrequestAllowance({ database: 0, external: 0, total: 0 }, read),
    );
    expect(result).toEqual({
      error:
        "Subrequest allowance exceeded: 1 database + 0 external calls. Blocked database operation: child site statement",
      ok: false,
    });
  });

  it("connects with the site's read-only URL and token", async () => {
    await read();
    expect(createStub.calls[0]!.args).toEqual([
      "libsql://site.example",
      "ro-token",
    ]);
  });
});
