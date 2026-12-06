import { assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, describe, it as test } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { encrypt } from "#crypto/encryption.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { insertInto } from "#db/write.ts";
import { getSessionCookieName } from "#shared/cookies.ts";
import { requireEnv } from "#shared/env.ts";
import { storedListingFields } from "#shared/listing-fields.ts";
import { expectHtmlEscaped, rejectionMessage } from "#test-utils/assertions.ts";
import { createTestDb, resetDb } from "#test-utils/db.ts";
import {
  emailTestSandbox,
  expectSendNoop,
  rejectedFetch,
} from "#test-utils/email.ts";
import {
  expectFetchSilent,
  expectNtfyNotification,
  stubNtfyFetch,
} from "#test-utils/fetch-stub.ts";
import {
  generateTestListingName,
  resetTestSlugCounter,
} from "#test-utils/internal.ts";
import {
  mockFormRequest,
  mockRequest,
  randomString,
  testRequest,
  wait,
  withMocks,
} from "#test-utils/mocks.ts";
import {
  getSetupState,
  invalidateTestDbCache,
} from "#test-utils/test-state.ts";

describe("test-utils — stubs, caches & request mocks", () => {
  afterEach(() => {
    resetDb();
  });

  const expectFormPostWithBody = async (
    request: Request,
    ...bodyContains: string[]
  ): Promise<void> => {
    expect(request.method).toBe("POST");
    expect(request.headers.get("content-type")).toBe(
      "application/x-www-form-urlencoded",
    );
    const body = await request.text();
    for (const expected of bodyContains) {
      assertStringIncludes(body, expected);
    }
  };

  describe("rejectionMessage", () => {
    test("returns the thrown error's message", async () => {
      const msg = await rejectionMessage(Promise.reject(new Error("kaboom")));
      expect(msg).toBe("kaboom");
    });

    test("returns empty string when the promise resolves", async () => {
      const msg = await rejectionMessage(Promise.resolve("ok"));
      expect(msg).toBe("");
    });
  });

  describe("expectHtmlEscaped", () => {
    test("passes when script tags are escaped", () => {
      expectHtmlEscaped("hello &lt;script&gt;alert(1)&lt;/script&gt;");
    });
  });

  describe("expectSendNoop", () => {
    test("stubs fetch, asserts false return and zero calls", async () => {
      const sandbox = emailTestSandbox();
      await expectSendNoop(sandbox, () => Promise.resolve(false));
      sandbox.teardown();
    });
  });

  describe("rejectedFetch", () => {
    test("rejects with a descriptive error", async () => {
      await expect(rejectedFetch()).rejects.toThrow("should not be called");
    });
  });

  describe("expectFetchSilent", () => {
    test("stubs fetch and asserts zero calls when body does not fetch", async () => {
      await expectFetchSilent(() => Promise.resolve());
    });

    test("passes fetch calls to a custom assertion", async () => {
      let callCount = 0;
      await expectFetchSilent(
        async () => {
          await fetch("https://example.com/check");
        },
        (calls) => {
          callCount = calls.length;
        },
      );
      expect(callCount).toBe(1);
    });
  });

  describe("withMocks", () => {
    test("restores the mock before running custom cleanup", async () => {
      const calls: string[] = [];
      await withMocks(
        () => ({ restore: () => calls.push("restore") }),
        () => {
          calls.push("body");
        },
        () => {
          calls.push("cleanup");
        },
      );
      expect(calls).toEqual(["body", "restore", "cleanup"]);
    });
  });

  describe("stubNtfyFetch", () => {
    test("stubs globalThis.fetch and sets NTFY_URL env", async () => {
      const { fetchStub, restore } = stubNtfyFetch();
      using _env = restore;
      using _fetch = fetchStub;
      await globalThis.fetch("https://ntfy.sh/test-topic", {
        body: "hello",
        method: "POST",
      });
      expectNtfyNotification(fetchStub, "hello");
    });
  });
  describe("internal caches", () => {
    test("start with no cached setup state", () => {
      invalidateTestDbCache();
      expect(getSetupState()).toBe(null);
    });
  });

  describe("createTestDb", () => {
    test("creates an in-memory database that can execute queries", async () => {
      await createTestDb();
      const { getDb } = await import("#db/client.ts");
      const result = await getDb().execute(sql`SELECT 1 as test`);
      expect(result.rows.length).toBe(1);
      assertArrayIncludes(result.columns, ["test"]);
    });
  });

  describe("resetDb", () => {
    test("leaves a non-file DB_URL alone (nothing on disk to remove)", async () => {
      const { withEnv } = await import("#test-utils/env.ts");
      using _env = withEnv({ DB_URL: ":memory:" });
      // Must not try to close or unlink a file for :memory:.
      expect(() => resetDb()).not.toThrow();
    });

    test("resets database so next createTestDb gives clean state", async () => {
      await createTestDb();
      const { getDb } = await import("#db/client.ts");
      // Insert data into the first DB
      await getDb().execute(
        insertInto(tables.listings, {
          created: "2024-01-01",
          fields: storedListingFields("email"),
          maxAttendees: 10,
          slug: await encrypt("old"),
          slugIndex: await hmacHash("old"),
        }),
      );
      resetDb();
      // After reset, we need to set up again to get a working db
      await createTestDb();
      // Data from previous test should be gone
      const result = await getDb().execute(sql`SELECT * FROM listings`);
      expect(result.rows.length).toBe(0);
    });

    test("can be called after the active temp database was already removed", async () => {
      await createTestDb();
      resetDb();

      expect(() => resetDb()).not.toThrow();
    });

    test("propagates a close failure after removing the temp database", async () => {
      await createTestDb();
      const url = requireEnv("DB_URL");
      expect(url.startsWith("file:")).toBe(true);
      const path = url.slice("file:".length);
      const { getDb } = await import("#db/client.ts");
      using _close = stub(getDb(), "close", () => {
        throw new Error("close failed");
      });

      expect(() => resetDb()).toThrow("close failed");
      await expect(Deno.stat(path)).rejects.toThrow(Deno.errors.NotFound);
    });

    test("removes SQLite sidecar files for the active temp database", async () => {
      await createTestDb();
      const path = requireEnv("DB_URL").slice("file:".length);
      const sidecars = [`${path}-journal`, `${path}-shm`, `${path}-wal`];
      for (const sidecar of sidecars) {
        Deno.writeTextFileSync(sidecar, "left");
      }

      resetDb();

      for (const sidecar of sidecars) {
        await expect(Deno.stat(sidecar)).rejects.toThrow(Deno.errors.NotFound);
      }
    });
  });

  describe("mockRequest", () => {
    test("creates a GET request by default", () => {
      const request = mockRequest("/test");
      expect(request.method).toBe("GET");
      expect(request.url).toBe("http://localhost/test");
    });

    test("accepts custom options", () => {
      const request = mockRequest("/test", { method: "POST" });
      expect(request.method).toBe("POST");
    });
  });

  describe("mockFormRequest", () => {
    test("creates a POST request with form data", async () => {
      const request = mockFormRequest("/test", {
        email: "john@example.com",
        name: "John",
      });
      await expectFormPostWithBody(
        request,
        "name=John",
        "email=john%40example.com",
      );
    });

    test("includes cookie when provided", () => {
      const request = mockFormRequest(
        "/test",
        { name: "John" },
        `${getSessionCookieName()}=abc123`,
      );
      expect(request.headers.get("cookie")).toBe(
        `${getSessionCookieName()}=abc123`,
      );
    });
  });

  describe("testRequest", () => {
    test("creates a GET request by default", () => {
      const request = testRequest("/test");
      expect(request.method).toBe("GET");
      expect(request.url).toBe("http://localhost/test");
      expect(request.headers.get("host")).toBe("localhost");
    });

    test("formats session token as cookie", () => {
      const request = testRequest("/admin/logout", "abc123");
      expect(request.headers.get("cookie")).toBe(
        `${getSessionCookieName()}=abc123`,
      );
    });

    test("uses raw cookie string when provided", () => {
      const request = testRequest("/admin/", null, {
        cookie: `${getSessionCookieName()}=xyz; other=value`,
      });
      expect(request.headers.get("cookie")).toBe(
        `${getSessionCookieName()}=xyz; other=value`,
      );
    });

    test("token takes precedence over cookie", () => {
      const request = testRequest("/admin/", "token123", {
        cookie: `${getSessionCookieName()}=other`,
      });
      expect(request.headers.get("cookie")).toBe(
        `${getSessionCookieName()}=token123`,
      );
    });

    test("creates POST request with form data", async () => {
      const request = testRequest("/admin/login", null, {
        data: { password: "secret", username: "admin" },
      });
      await expectFormPostWithBody(
        request,
        "username=admin",
        "password=secret",
      );
    });

    test("combines token with form data", async () => {
      const request = testRequest("/admin/listing/new", "mytoken", {
        data: { name: "Test Listing" },
      });
      expect(request.method).toBe("POST");
      expect(request.headers.get("cookie")).toBe(
        `${getSessionCookieName()}=mytoken`,
      );
      const body = await request.text();
      assertStringIncludes(body, "name=Test+Listing");
    });

    test("allows custom method override", () => {
      const request = testRequest("/admin/listing/1", "token", {
        method: "DELETE",
      });
      expect(request.method).toBe("DELETE");
    });

    test("allows custom method with form data", async () => {
      const request = testRequest("/admin/listing/1", null, {
        data: { name: "Updated" },
        method: "PUT",
      });
      expect(request.method).toBe("PUT");
      const body = await request.text();
      assertStringIncludes(body, "name=Updated");
    });
  });

  describe("randomString", () => {
    test("generates string of specified length", () => {
      const str = randomString(10);
      expect(str.length).toBe(10);
    });

    test("generates alphanumeric string", () => {
      const str = randomString(100);
      expect(str).toMatch(/^[a-zA-Z0-9]+$/);
    });

    test("generates different strings each time", () => {
      const str1 = randomString(20);
      const str2 = randomString(20);
      expect(str1).not.toBe(str2);
    });
  });

  describe("wait", () => {
    test("waits for specified milliseconds", async () => {
      const start = Date.now();
      await wait(50);
      const elapsed = Date.now() - start;
      expect(elapsed).toBeGreaterThanOrEqual(45);
    });
  });

  describe("generateTestListingName", () => {
    test("generates incrementing names", () => {
      resetTestSlugCounter();
      expect(generateTestListingName()).toBe("Test Listing 1");
      expect(generateTestListingName()).toBe("Test Listing 2");
      expect(generateTestListingName()).toBe("Test Listing 3");
    });

    test("resetTestSlugCounter resets counter to 0", () => {
      generateTestListingName(); // Trigger lazy init if needed
      resetTestSlugCounter();
      expect(generateTestListingName()).toBe("Test Listing 1");
    });
  });
});
