import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { DatabaseBusyError } from "#db/busy-error.ts";
import { getDb } from "#db/client.ts";
import { ALL_SETTINGS_KEYS, CONFIG_KEYS, settings } from "#db/settings.ts";
import { sql } from "#db/sql.ts";
import { handleRequest } from "#routes";
import { buildFlashCookie } from "#shared/cookies.ts";
import { initSentry } from "#shared/sentry.ts";
import { expectIncludesAll, getHeader } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { withMigrationLock } from "#test-utils/db-helpers/migration-lock.ts";
import { aroundDbRead } from "#test-utils/db-helpers/row-check.ts";
import { withEnv } from "#test-utils/env.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import { mockFormRequest, mockRequest } from "#test-utils/request.ts";
import { resetSentry, sentryRequestBody } from "#test-utils/sentry.ts";
import { testCookie } from "#test-utils/session.ts";
import { enablePublicSite } from "#test-utils/settings.ts";
import { expectTemporaryError } from "#test-utils/temporary-error.ts";
import { withVirtualBackoff } from "#test-utils/virtual-time.ts";

const deleteSetting = async (key: string): Promise<void> => {
  await getDb().execute(sql`DELETE FROM settings WHERE key = ${key}`);
  settings.invalidateCache();
};

/** A POST whose body stream dies mid-transfer, like a client that opens the
 * request and hangs up before the body arrives. The cast covers `duplex`:
 * the runtime needs it for a stream body, but Deno 2.5.6's RequestInit type
 * does not know it. */
const brokenBodyPost = (path: string): Request =>
  new Request(`http://localhost${path}`, {
    body: new ReadableStream({
      start(controller) {
        controller.error(new Error("connection dropped mid-body"));
      },
    }),
    duplex: "half",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      host: "localhost",
    },
    method: "POST",
  } as RequestInit);

describeWithEnv("request pipeline", { db: true }, () => {
  const errors = setupErrorSpy();

  it("runs an ordinary page through routing and response security", async () => {
    await enablePublicSite();
    const response = await handleRequest(mockRequest("/"));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=0, s-maxage=60, must-revalidate",
    );
  });

  it("keeps ticket pages embeddable inside the request scopes", async () => {
    const listing = await createTestListing({ maxAttendees: 50 });
    const response = await handleRequest(
      mockRequest(`/ticket/${listing.slug}`),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("x-frame-options")).toBeNull();
    expect(response.headers.get("x-robots-tag")).toBe("index, follow");
  });

  it("uses the configured payment provider in response security", async () => {
    await settings.update.paymentProvider("square");
    await settings.update.square.sandbox(true);
    const response = await handleRequest(mockRequest("/"));
    assertStringIncludes(
      response.headers.get("content-security-policy") ?? "",
      "https://connect.squareupsandbox.com",
    );
  });

  it("rejects a body-bearing POST with no content type", async () => {
    const request = new Request("http://localhost/admin/login", {
      body: new Uint8Array([1]),
      method: "POST",
    });
    expect(request.headers.get("content-type")).toBeNull();

    const response = await handleRequest(request);
    expect(response.status).toBe(415);
    assertStringIncludes(await response.text(), "Invalid Content-Type");
  });

  it("redirects a tracked GET before touching the database", async () => {
    const queries: string[] = [];
    const restore = recordQueries(queries);
    let response: Response;
    try {
      response = await handleRequest(
        mockRequest("/ticket/listing?keep=yes&utm_source=test"),
      );
    } finally {
      restore();
    }
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("/ticket/listing?keep=yes");
    expect(queries).toEqual([]);
  });

  it("does not clean tracking parameters from a POST", async () => {
    const response = await handleRequest(
      mockFormRequest("/admin/login?utm_source=test", { password: "test" }),
    );
    expect(response.status).not.toBe(301);
  });

  it("serves the migration page while another request owns the lock", async () => {
    await enablePublicSite();
    // Let due maintenance commit before this test records the revision.
    await handleRequest(mockRequest("/", { headers: { cookie: "visit=1" } }));
    const before = await handleRequest(mockRequest("/"));
    const headers = { "if-none-match": getHeader(before, "etag") };
    expect((await handleRequest(mockRequest("/", { headers }))).status).toBe(
      304,
    );
    const expectMigrationNotice = async () => {
      const response = await handleRequest(mockRequest("/", { headers }));
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      assertStringIncludes(await response.text(), "Update In Progress");
    };
    await withMigrationLock(expectMigrationNotice);
    await withMigrationLock(async () => {
      using _busy = stub(settings, "loadKeys", () =>
        Promise.reject(new DatabaseBusyError()),
      );
      await expectMigrationNotice();
    });
  });

  /** A path nothing serves must die as a silent bare 404: no page, no report. */
  const expectBareSilent404 = async (path: string): Promise<void> => {
    const response = await handleRequest(brokenBodyPost(path));
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(errors.calls.length).toBe(0);
  };

  it("answers a POST to a path nothing serves with a bare 404 and no error", async () => {
    await expectBareSilent404("/signin");
    await expectBareSilent404("/listings/extra");
    await expectBareSilent404("/order/extra");
    await expectBareSilent404("/wallet/token/extra");
    await expectBareSilent404("/invoice/token/extra");
    await expectBareSilent404("/image/extra");
  });

  it("refuses a POST to a GET-only page or asset before the body read", async () => {
    for (const path of [
      "/",
      "/listings",
      "/favicon.ico",
      "/order/availability",
      "/image/abc.jpg",
      "/invoice/token",
    ]) {
      const response = await handleRequest(brokenBodyPost(path));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET");
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("content-security-policy")).toContain(
        "frame-ancestors 'none'",
      );
    }
    expect(errors.calls.length).toBe(0);
  });

  it("refuses a valid form POST to a GET-only page before any database work", async () => {
    const queries: string[] = [];
    const restore = recordQueries(queries);
    let response: Response;
    try {
      response = await handleRequest(mockFormRequest("/", { any: "field" }));
    } finally {
      restore();
    }
    expect(response.status).toBe(405);
    expect(await response.text()).toBe("");
    expect(queries).toEqual([]);
  });

  it("still reports a body that dies on a route the app serves", async () => {
    using _env = withEnv({ TEST_EXPECT_ERROR: "1" });
    const response = await handleRequest(brokenBodyPost("/payment/webhook"));

    expect(errors.contains("E_CDN_REQUEST")).toBe(true);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("connection dropped");
  });

  it("answers HEAD with the GET error headers but no body", async () => {
    const get = await handleRequest(mockRequest("/signin"));
    expect(get.status).toBe(404);
    assertStringIncludes(await get.text(), "Not Found");

    const head = await handleRequest(
      mockRequest("/signin", { method: "HEAD" }),
    );
    expect(head.status).toBe(404);
    expect(head.headers.get("content-type")).toBe(
      get.headers.get("content-type"),
    );
    expect(head.body).toBeNull();
  });

  for (const method of ["GET", "HEAD"]) {
    it(`does not retry an unexpected ${method} failure`, async () => {
      using _env = withEnv({ TEST_EXPECT_ERROR: "1" });
      using _fault = stub(getDb(), "execute", () => {
        throw new Error("Database read failed");
      });

      const response = await handleRequest(
        mockRequest("/ticket/nonexistent", { method }),
      );
      expect(response.status).toBe(500);
      expect(response.headers.get("retry-after")).toBeNull();
      expect(await response.text()).not.toContain('http-equiv="refresh"');
    });
  }

  it("an exhausted transport failure keeps the auto-refresh page and groups its report", async () => {
    using _env = withEnv({
      SENTRY_URL: "https://abc123@bugs.example.test/2",
      TEST_EXPECT_ERROR: "1",
    });
    await initSentry();
    const fetchStub = stubFetch(() => new Response("{}", { status: 200 }));
    try {
      using _fault = stub(getDb(), "execute", () => {
        throw new TypeError(
          "error sending request from 85.208.99.12:41022 for https://mydb.aws-eu-west-1.turso.io/v2/pipeline (203.0.113.7:443): client error (SendRequest): connection closed before message completed",
        );
      });

      const response = await withVirtualBackoff(() =>
        handleRequest(mockRequest("/ticket/nonexistent")),
      );
      await expectTemporaryError(true)(response);
      expect(errors.contains("E_DB_CONNECTION")).toBe(true);
      // The fingerprint leaves the connection's IP, port, and database host
      // out, so every event of one transport kind on one route groups into a
      // single bug-catcher issue.
      assertStringIncludes(
        sentryRequestBody(fetchStub.calls),
        '"fingerprint":["E_DB_CONNECTION","db-transport","transport-send","GET","/ticket/[redacted]"]',
      );
    } finally {
      fetchStub.restore();
      resetSentry();
    }
  });

  it("rethrows unexpected errors in test mode", async () => {
    const { invalidateListingsCache } = await import("#db/listings/records.ts");
    invalidateListingsCache();
    await settings.loadKeys(ALL_SETTINGS_KEYS);
    using _env = withEnv({ TEST_EXPECT_ERROR: undefined });
    using _executeStub = stub(getDb(), "execute", () => {
      throw new Error("synthetic db failure");
    });
    await expect(
      handleRequest(mockRequest("/ticket/nonexistent")),
    ).rejects.toThrow("synthetic db failure");
    expect(errors.contains("E_CDN_REQUEST")).toBe(true);
  });

  for (const table of ["group_listings", "modifiers", "image_uses"]) {
    it(`retries the booking page after a busy read of ${table}`, async () => {
      await enablePublicSite();
      const listing = await createTestListing({ name: "Live concert" });
      const path = `/ticket/${listing.slug}`;
      const db = getDb();
      const batch = db.batch.bind(db);
      {
        using _busy = stub(db, "batch", (statements, mode) => {
          if (statements.some(({ sql }) => sql.includes(table))) {
            throw new DatabaseBusyError();
          }
          return batch(statements, mode);
        });
        const failed = await handleRequest(mockRequest(path));
        expect(failed.status).toBe(503);
        expect(failed.headers.get("cache-control")).toBe("private, no-store");
      }
      const retried = await handleRequest(mockRequest(path));
      expect(retried.status).toBe(200);
      expectIncludesAll(await retried.text(), [
        "Live concert",
        `action="${path}"`,
      ]);
    });
  }

  it("does not validate a page if the primary revision read fails", async () => {
    await enablePublicSite();
    const before = await handleRequest(mockRequest("/"));
    const headers = { "if-none-match": getHeader(before, "etag") };
    using _busy = stub(getDb(), "batch", () => {
      throw new DatabaseBusyError();
    });
    const response = await handleRequest(mockRequest("/", { headers }));
    expect(response.status).toBe(503);
    expect(response.headers.get("etag")).toBeNull();
    expect(getHeader(response, "cache-control")).toBe("private, no-store");
  });

  it("keeps the public page theme when a later listing read fails", async () => {
    await enablePublicSite();
    await getDb().batch([
      sql`INSERT OR REPLACE INTO settings (key, value) VALUES ('theme', 'dark')`,
      sql`INSERT OR REPLACE INTO settings (key, value) VALUES ('settings_version', '4321')`,
    ]);
    using _busy = aroundDbRead(
      (statement) => /\bFROM\s+"?listings\b/i.test(statement),
      () => Promise.reject(new DatabaseBusyError()),
    );
    const response = await handleRequest(mockRequest("/listings"));
    expect(response.status).toBe(503);
    expect(response.headers.get("etag")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expectIncludesAll(await response.text(), [
      "The database is too busy.",
      'data-theme="dark"',
      "/custom.css?v=4321",
    ]);
  });

  for (const [path, method] of [
    ["/ticket/anything", "HEAD"],
    ["/", "GET"],
  ] as const) {
    it(`turns a busy database error on ${method} ${path} into the retry page`, async () => {
      using _read = stub(getDb(), "execute", () => {
        throw new DatabaseBusyError();
      });
      const response = await handleRequest(mockRequest(path, { method }));
      expect(response.status).toBe(503);
      if (method === "HEAD") {
        expect(response.body).toBeNull();
      } else {
        expectIncludesAll(await response.text(), [
          "The database is too busy.",
          'http-equiv="refresh"',
        ]);
      }
      expect(errors.contains("E_DB_BUSY")).toBe(true);
    });
  }

  it("clears an unusable session and sends the user to login", async () => {
    await deleteSetting(CONFIG_KEYS.WRAPPED_PRIVATE_KEY);
    const response = await handleRequest(
      mockRequest("/admin", { headers: { cookie: await testCookie() } }),
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/admin");
    const cookie = getHeader(response, "set-cookie");
    expectIncludesAll(cookie, ["session=", "Max-Age=0"]);
  });

  it("refuses an unsupported setup method while setup is incomplete", async () => {
    await deleteSetting(CONFIG_KEYS.SETUP_COMPLETE);
    settings.setup.clearCache();

    const response = await handleRequest(
      mockRequest("/setup/", { method: "PUT" }),
    );

    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET, POST");
  });

  it("reads and clears a keyed flash cookie", async () => {
    const cookie = buildFlashCookie("notice", "Saved from cookie", true).split(
      ";",
    )[0]!;

    const response = await handleRequest(
      mockRequest("/admin/login?flash=notice", {
        headers: { cookie },
      }),
    );

    assertStringIncludes(await response.text(), "Saved from cookie");
    assertStringIncludes(getHeader(response, "set-cookie"), "flash_notice=;");
  });
});
