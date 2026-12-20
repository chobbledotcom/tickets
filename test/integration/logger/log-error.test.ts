import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
} from "@std/testing/bdd";
import {
  N_PLUS_ONE_THRESHOLD,
  setN1GuardNotifyOnly,
  trackSql,
} from "#db/query-log.ts";
import { CONFIG_KEYS, settings } from "#db/settings.ts";
import { sql, sqlList } from "#db/sql.ts";
import { sendEmail } from "#shared/email.ts";
import {
  bestEffort,
  ErrorCode,
  errorCodeLabel,
  logError,
  logErrorLocal,
  withDeferredErrorReports,
} from "#shared/logger.ts";
import { flushPendingWork } from "#shared/pending-work.ts";
import { stripeClientRuntime } from "#shared/stripe/runtime.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { createTestDbWithSetup, resetDb } from "#test-utils/db.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { minimalEmailMessage, testEmailConfig } from "#test-utils/email.ts";
import { type EnvScope, withEnv } from "#test-utils/env.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

// Outer describe ensures sequential execution — createTestListing() calls
// handleRequest which sets a request-scoped ID via AsyncLocalStorage.
// Without sequential ordering, that context can leak into later blocks.
describe("error code table", () => {
  // Codes are persisted into the activity log and matched by admin tooling, so
  // a blanked or duplicated code would corrupt every logged error's identity.
  it("every code is E_-prefixed, unique, and labelled", () => {
    const codes = Object.values(ErrorCode);
    expect(codes.length).toBeGreaterThan(0);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) {
      expect(code).toMatch(/^E_[A-Z_]+$/);
      expect(errorCodeLabel[code].length, code).toBeGreaterThan(0);
    }
  });
});

describe("log-error", () => {
  // The first Stripe call of an isolate opens the pooled socket to
  // stripe-mock. Open it here, outside any test's span, so the leak detector
  // does not pin a shared socket on whichever test runs first.
  beforeAll(async () => {
    const client = await stripeClientRuntime.get();
    if (client) await client.balance.retrieve();
  });

  describe("logError", () => {
    const spyRef = setupErrorSpy();
    let env: EnvScope;

    beforeEach(() => {
      env = withEnv({ NTFY_URL: undefined });
    });

    afterEach(() => {
      env.dispose();
    });

    it("logs error code only", () => {
      logError({ code: ErrorCode.DB_CONNECTION });
      expect(spyRef.lastMessage()).toBe("[Error] E_DB_CONNECTION");
    });

    it("logs error with listing ID", () => {
      logError({ code: ErrorCode.CAPACITY_EXCEEDED, listingId: 42 });
      expect(spyRef.lastMessage()).toBe(
        "[Error] E_CAPACITY_EXCEEDED listing=42",
      );
    });

    it("logs error with attendee ID", () => {
      logError({ attendeeId: 99, code: ErrorCode.DB_QUERY });
      expect(spyRef.lastMessage()).toBe("[Error] E_DB_QUERY attendee=99");
    });

    it("logs error with detail", () => {
      logError({ code: ErrorCode.STRIPE_SIGNATURE, detail: "mismatch" });
      expect(spyRef.lastMessage()).toBe(
        '[Error] E_STRIPE_SIGNATURE detail="mismatch"',
      );
    });

    it("logs error with all context fields", () => {
      logError({
        attendeeId: 2,
        code: ErrorCode.NOT_FOUND_LISTING,
        detail: "inactive",
        listingId: 1,
      });
      expect(spyRef.lastMessage()).toBe(
        '[Error] E_NOT_FOUND_LISTING listing=1 attendee=2 detail="inactive"',
      );
    });

    it("sends ntfy notification when NTFY_URL is configured", async () => {
      using _env = withEnv({ NTFY_URL: "https://ntfy.sh/test-topic" });
      using fetchStub = stubFetch(new Response());

      await withRequestContext(async () => {
        logError({ code: ErrorCode.DB_QUERY });
        await flushPendingWork();
      });

      expect(
        fetchStub.calls
          .filter((call) => call.args[0] === "https://ntfy.sh/test-topic")
          .map((call) => (call.args[1] as RequestInit).body),
      ).toEqual(["E_DB_QUERY"]);
    });

    it("skips ntfy and activity log outside pending work scope", () => {
      using fetchStub = stubFetch(new Response());
      using _env = withEnv({ NTFY_URL: "https://ntfy.sh/test-topic" });

      logError({ code: ErrorCode.DB_CONNECTION });
      expect(spyRef.lastMessage()).toBe("[Error] E_DB_CONNECTION");
      expect(fetchStub.calls.length).toBe(0);
    });

    it("defers fan-out until critical work has unwound", async () => {
      using _env = withEnv({ NTFY_URL: "https://ntfy.sh/test-topic" });
      using fetchStub = stubFetch(new Response());
      const steps: string[] = [];

      await withRequestContext(async () => {
        await withDeferredErrorReports(async () => {
          logError({ code: ErrorCode.PAYMENT_REFUND });
          steps.push(`work:${fetchStub.calls.length}`);
        });
        steps.push(`unwound:${fetchStub.calls.length}`);
        await flushPendingWork();
      });

      expect(steps).toEqual(["work:0", "unwound:1"]);
    });

    it("nested deferred scopes share the outer boundary", async () => {
      using _env = withEnv({ NTFY_URL: "https://ntfy.sh/test-topic" });
      using fetchStub = stubFetch(new Response());

      await withRequestContext(async () => {
        await withDeferredErrorReports(async () => {
          await withDeferredErrorReports(async () => {
            logError({ code: ErrorCode.PAYMENT_REFUND });
          });
          expect(fetchStub.calls).toHaveLength(0);
        });
        expect(fetchStub.calls).toHaveLength(1);
        await flushPendingWork();
      });
    });

    describe("activity log persistence", () => {
      beforeEach(async () => {
        await createTestDbWithSetup();
      });

      afterEach(() => {
        resetDb();
      });

      /** The listing ids the activity log recorded for one exact message. */
      const listingIdsFor = async (
        message: string,
      ): Promise<(number | null)[]> =>
        (await getAllActivityLog())
          .filter((entry) => entry.message === message)
          .map(({ listingId }) => listingId);

      it("persists error to activity log", async () => {
        await withRequestContext(async () => {
          logError({
            code: ErrorCode.STRIPE_CHECKOUT,
            detail: "session creation failed",
          });
          await flushPendingWork();
        });

        expect(
          await listingIdsFor(
            "Error: Stripe checkout failed (session creation failed)",
          ),
        ).toEqual([null]);
      });

      it("persists error with listing ID to activity log", async () => {
        const listing = await createTestListing();
        await withRequestContext(async () => {
          logError({
            code: ErrorCode.PAYMENT_REFUND,
            detail: "refund declined",
            listingId: listing.id,
          });
          await flushPendingWork();
        });

        expect(
          await listingIdsFor("Error: Payment refund failed (refund declined)"),
        ).toEqual([listing.id]);
      });

      it("persists error without detail to activity log", async () => {
        await withRequestContext(async () => {
          logError({ code: ErrorCode.DB_CONNECTION });
          await flushPendingWork();
        });

        const entries = await getAllActivityLog();
        expect(entries.map(({ message }) => message)).toEqual([
          "Error: Database connection failed",
        ]);
      });

      it("persists a failed email provider reason", async () => {
        using _fetch = stubFetch(
          new Response('{"message":"provider-activity-marker"}', {
            status: 422,
          }),
        );

        await withRequestContext(() =>
          sendEmail(testEmailConfig, minimalEmailMessage),
        );

        const messages = (await getAllActivityLog()).map(
          ({ message }) => message,
        );
        assertArrayIncludes(messages, [
          "Error: Email send failed (provider=resend status=422) — provider-activity-marker",
        ]);
      });

      it("persists every independent error in one request", async () => {
        await withRequestContext(async () => {
          logError({ code: ErrorCode.DB_CONNECTION });
          logError({ code: ErrorCode.DB_QUERY });
          await flushPendingWork();
        });

        const entries = await getAllActivityLog();
        expect(entries.map(({ message }) => message).toSorted()).toEqual([
          "Error: Database connection failed",
          "Error: Database query failed",
        ]);
      });

      it("does not persist an error raised by error persistence", async () => {
        const settingsRead =
          sql`SELECT key, value FROM settings WHERE key IN (${sqlList([CONFIG_KEYS.SETTINGS_VERSION, CONFIG_KEYS.PUBLIC_KEY])})`
            .sql;
        setN1GuardNotifyOnly(true);
        try {
          await withRequestContext(() =>
            withRequestContext(async () => {
              for (let count = 0; count < N_PLUS_ONE_THRESHOLD; count++) {
                await trackSql(settingsRead, () => Promise.resolve());
              }
              settings.invalidateCache();
              logError({ code: ErrorCode.DB_CONNECTION });
              await flushPendingWork();
            }),
          );
        } finally {
          setN1GuardNotifyOnly(null);
        }

        expect(spyRef.contains("N+1 query detected")).toBe(true);
        await settings.loadKeys([CONFIG_KEYS.WRAPPED_PRIVATE_KEY]);
        const messages = (await getAllActivityLog()).map(
          ({ message }) => message,
        );
        assertArrayIncludes(messages, ["Error: Database connection failed"]);
        expect(messages.some((message) => message.includes("N+1 query"))).toBe(
          false,
        );
      });

      it("flushes every deferred error when critical work throws", async () => {
        const failure = new Error("critical refund work failed");
        let caught: unknown;
        try {
          await withRequestContext(() =>
            withDeferredErrorReports(async () => {
              logError({ code: ErrorCode.DB_CONNECTION });
              logError({ code: ErrorCode.DB_QUERY });
              throw failure;
            }),
          );
        } catch (error) {
          caught = error;
        }

        expect(caught).toBe(failure);
        const messages = (await getAllActivityLog()).map(
          ({ message }) => message,
        );
        assertArrayIncludes(messages, ["Error: Database connection failed"]);
        assertArrayIncludes(messages, ["Error: Database query failed"]);
      });
    });
  });

  describe("logErrorLocal", () => {
    const spyRef = setupErrorSpy();

    it("logs error to console", () => {
      logErrorLocal({ code: ErrorCode.DB_CONNECTION });
      expect(spyRef.lastMessage()).toBe("[Error] E_DB_CONNECTION");
    });

    it("logs error with all context fields", () => {
      logErrorLocal({
        code: ErrorCode.CDN_REQUEST,
        detail: "ntfy send failed",
        listingId: 5,
      });
      expect(spyRef.lastMessage()).toBe(
        '[Error] E_CDN_REQUEST listing=5 detail="ntfy send failed"',
      );
    });

    it("does not send ntfy notification", () => {
      using _env = withEnv({ NTFY_URL: "https://ntfy.sh/test-topic" });
      using fetchStub = stubFetch(new Response());

      logErrorLocal({ code: ErrorCode.DB_QUERY });
      expect(fetchStub.calls.length).toBe(0);
    });
  });

  describe("bestEffort", () => {
    const spyRef = setupErrorSpy();

    it("runs the operation and logs nothing on success", async () => {
      let ran = false;
      await bestEffort("stats write", async () => {
        ran = true;
      });
      expect(ran).toBe(true);
      expect(spyRef.calls.length).toBe(0);
    });

    it("logs the failure under DB_QUERY and does not rethrow", async () => {
      // Resolves rather than throwing, so the critical caller carries on.
      await bestEffort("stats write", async () => {
        throw new Error("blob corrupt");
      });
      expect(spyRef.lastMessage()).toBe(
        '[Error] E_DB_QUERY detail="stats write: Error: blob corrupt"',
      );
    });
  });
});
