import * as Sentry from "@sentry/deno";
import { assert, assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { afterEach, beforeEach, describe, it as test } from "@std/testing/bdd";
import { spy } from "@std/testing/mock";
import { FakeTime } from "@std/testing/time";
import { getEffectiveDomain } from "#shared/config.ts";
import {
  ErrorCode,
  type ErrorContext,
  formatErrorMessage,
} from "#shared/logger.ts";
import { runWithRequestContext } from "#shared/request-context.ts";
import {
  captureServerError,
  initSentry,
  releaseFromCommit,
  sendSentryTest,
} from "#shared/sentry.ts";
import { type EnvScope, withEnv } from "#test-utils/env.ts";
import { stubFetch } from "#test-utils/fetch-stub.ts";
import { resetSentry } from "#test-utils/sentry.ts";

const DSN = "https://abc123@bugs.example.test/2";

const bodyText = (body: BodyInit | null | undefined): string =>
  typeof body === "string"
    ? body
    : new TextDecoder().decode(body as Uint8Array);

describe("sentry", () => {
  let fetchStub: ReturnType<typeof stubFetch>;

  beforeEach(() => {
    fetchStub = stubFetch(() => new Response("{}", { status: 200 }));
  });

  afterEach(() => {
    fetchStub.restore();
    resetSentry();
  });

  const firstFetchBody = (): string => {
    const [, options] = fetchStub.calls[0]!.args as [string, RequestInit];
    return bodyText(options.body);
  };

  const withSentry = async <T>(body: () => Promise<T>): Promise<T> => {
    using _env = withEnv({ SENTRY_URL: DSN });
    await initSentry();
    return await body();
  };

  const captureListingsError = (context: ErrorContext): Promise<void> =>
    runWithRequestContext(
      new Request("https://venue.example.com/admin/listings/42"),
      { clientIp: "203.0.113.7", locale: "en" },
      () => captureServerError(context),
    );

  const useHungTransport = async (): Promise<EnvScope> => {
    const env = withEnv({ SENTRY_URL: DSN });
    await initSentry();
    fetchStub.restore();
    fetchStub = stubFetch(() => new Promise<Response>(() => {}));
    return env;
  };

  const trackSettlement = <T>(pending: Promise<T>) => {
    const state = { settled: false };
    return {
      pending: pending.finally(() => {
        state.settled = true;
      }),
      state,
    };
  };

  const responseWithStatus = (status: number): Response => {
    const response = Response.error();
    Object.defineProperty(response, "status", { value: status });
    return response;
  };

  describe("releaseFromCommit", () => {
    test("prefixes commit SHA and returns undefined when empty", () => {
      expect(releaseFromCommit("deadbeef")).toBe("chobble-tickets@deadbeef");
      expect(releaseFromCommit("")).toBe(undefined);
    });
  });

  describe("initSentry", () => {
    test("does not initialize when SENTRY_URL is unset", async () => {
      using _env = withEnv({ SENTRY_URL: undefined });
      expect(await initSentry()).toBe(false);
    });

    test("initializes once, starts manual client, disables tracing, and loads expected integrations", async () => {
      using _env = withEnv({ SENTRY_URL: DSN });
      using initSpy = spy(Sentry.DenoClient.prototype, "init");
      expect(await initSentry()).toBe(true);
      expect(await initSentry()).toBe(true);
      expect(initSpy.calls.length).toBe(1);
      const options = Sentry.getClient()?.getOptions();
      expect(options?.tracesSampleRate).toBe(0);
      expect((options?.integrations ?? []).map((i) => i.name)).toEqual([
        "Breadcrumbs",
        "LinkedErrors",
      ]);
    });

    test("does not load the integration that drops repeated errors", () =>
      withSentry(async () => {
        await captureServerError({ code: ErrorCode.DB_QUERY });
        await captureServerError({ code: ErrorCode.DB_QUERY });
        expect(fetchStub.calls.length).toBe(2);
      }));
  });

  describe("captureServerError", () => {
    const captureDbErrorBody = (): Promise<string> =>
      withSentry(async () => {
        await captureServerError({ code: ErrorCode.DB_QUERY });
        return firstFetchBody();
      });

    test("does nothing when Sentry is not initialized", async () => {
      using _env = withEnv({ SENTRY_URL: undefined });
      await captureServerError({ code: ErrorCode.DB_QUERY });
      expect(fetchStub.calls.length).toBe(0);
    });

    test("captures the original exception with its stack trace", () =>
      withSentry(async () => {
        await captureServerError({
          code: ErrorCode.CDN_REQUEST,
          detail: "GET /thing: kaboom",
          error: new Error("kaboom"),
        });
        expect(fetchStub.calls.length).toBe(1);
        const [url, options] = fetchStub.calls[0]!.args as [
          string,
          RequestInit,
        ];
        assertStringIncludes(url, "bugs.example.test");
        assertStringIncludes(url, "/api/2/envelope/");
        expect(options.method).toBe("POST");
        expect(options.referrerPolicy).toBe("strict-origin");
        const body = bodyText(options.body);
        assertStringIncludes(body, "kaboom");
        assertStringIncludes(body, "stacktrace");
        assertStringIncludes(body, ErrorCode.CDN_REQUEST);
        assertStringIncludes(body, "GET /thing: kaboom");
      }));

    test("sends the formatted message when no exception is attached", () =>
      withSentry(async () => {
        const context = {
          code: ErrorCode.STRIPE_SIGNATURE,
          detail: "mismatch",
        };
        await captureServerError(context);
        expect(fetchStub.calls.length).toBe(1);
        assertStringIncludes(firstFetchBody(), formatErrorMessage(context));
      }));

    test("tags the event with listing and attendee ids", () =>
      withSentry(async () => {
        await captureServerError({
          attendeeId: 99,
          code: ErrorCode.NOT_FOUND_ATTENDEE,
          listingId: 42,
        });
        const body = firstFetchBody();
        assertStringIncludes(body, '"listingId":"42"');
        assertStringIncludes(body, '"attendeeId":"99"');
      }));

    test("carries the detail as structured extra context, not just prose", () =>
      withSentry(async () => {
        await captureServerError({
          code: ErrorCode.CDN_REQUEST,
          detail: "structured-detail-marker",
          error: new Error("kaboom"),
        });
        assertStringIncludes(
          firstFetchBody(),
          '"extra":{"detail":"structured-detail-marker"}',
        );
      }));

    test("keeps the operator-only detail out of the report", () =>
      withSentry(async () => {
        await captureServerError({
          code: ErrorCode.EMAIL_SEND,
          detail: "provider=postmark status=422",
          operatorDetail: "Suppressed recipient boss@example.com",
        });
        const body = firstFetchBody();
        assertStringIncludes(body, "provider=postmark status=422");
        assert(!body.includes("Suppressed recipient"));
        assert(!body.includes("boss@example.com"));
        assert(!body.includes("operatorDetail"));
      }));

    test("marks the event as level error", async () => {
      const levels: string[] =
        (await captureDbErrorBody()).match(/"level":"[^"]*"/g) ?? [];
      assertArrayIncludes(levels, ['"level":"error"']);
      assert(!levels.includes('"level":"info"'));
    });

    test("keeps the root cause of a wrapped error", () =>
      withSentry(async () => {
        const cause = new Error("connection reset by peer");
        await captureServerError({
          code: ErrorCode.DB_QUERY,
          error: new Error("libsql execute failed", { cause }),
        });
        const body = firstFetchBody();
        assertStringIncludes(body, "libsql execute failed");
        assertStringIncludes(body, "connection reset by peer");
      }));

    test("keeps the console lines printed before the error", () =>
      withSentry(async () => {
        console.debug("a line worth keeping");
        await captureServerError({ code: ErrorCode.DB_QUERY });
        assertStringIncludes(firstFetchBody(), "a line worth keeping");
      }));

    test("names the site and the route the error happened on", () =>
      withSentry(async () => {
        await captureListingsError({ code: ErrorCode.DB_QUERY });
        const body = firstFetchBody();
        assertStringIncludes(body, '"transaction":"GET /admin/listings/[id]"');
        assertStringIncludes(body, '"site":"venue.example.com"');
        assertStringIncludes(
          body,
          '"url":"https://venue.example.com/admin/listings/[id]"',
        );
      }));

    test("never reports a ticket token", () =>
      withSentry(async () => {
        await runWithRequestContext(
          new Request("https://venue.example.com/t/9D5F57B232?email=a@b.test"),
          { clientIp: "203.0.113.7", locale: "en" },
          () => captureServerError({ code: ErrorCode.NOT_FOUND_ATTENDEE }),
        );
        const body = firstFetchBody();
        assert(!body.includes("9D5F57B232"));
        assert(!body.includes("a@b.test"));
        assertStringIncludes(body, '"transaction":"GET /t/[redacted]"');
      }));

    test("leaves out the tags it has no value for", async () => {
      const body = await captureDbErrorBody();
      assert(!body.includes("requestId"));
      assert(!body.includes('"url"'));
      assert(!body.includes("listingId"));
      assert(!body.includes("attendeeId"));
      assertStringIncludes(body, '"code":"E_DB_QUERY"');
    });

    test("names the site from its own settings when there is no request", async () => {
      assertStringIncludes(
        await captureDbErrorBody(),
        `"site":${JSON.stringify(getEffectiveDomain())}`,
      );
    });

    test("carries the request id the console lines carry", () =>
      withSentry(async () => {
        await captureListingsError({ code: ErrorCode.DB_QUERY });
        const requestIds =
          firstFetchBody().match(/"requestId":"([0-9a-f]{4})"/) ?? [];
        expect(requestIds[1]).toMatch(/^[0-9a-f]{4}$/);
      }));

    test("groups message reports by code and route, not by their detail", () =>
      withSentry(async () => {
        await captureListingsError({
          code: ErrorCode.IMAGE_BROKEN,
          detail: "image 4821 missing",
        });
        assertStringIncludes(
          firstFetchBody(),
          '"fingerprint":["E_IMAGE_BROKEN","GET","/admin/listings/[id]"]',
        );
      }));

    test("leaves grouping alone for a report that carries a stack trace", () =>
      withSentry(async () => {
        await captureServerError({
          code: ErrorCode.DB_QUERY,
          error: new Error("kaboom"),
        });
        assert(!firstFetchBody().includes('"fingerprint"'));
      }));

    test("does not add empty extra context", async () => {
      assert(!(await captureDbErrorBody()).includes('"extra"'));
    });

    test("honours the endpoint retry-after limit", async () => {
      using _env = withEnv({ SENTRY_URL: DSN });
      fetchStub.restore();
      fetchStub = stubFetch(
        new Response(null, { headers: { "retry-after": "60" }, status: 429 }),
      );
      await initSentry();
      await captureServerError({ code: ErrorCode.DB_QUERY });
      await captureServerError({ code: ErrorCode.DB_QUERY });
      expect(fetchStub.calls.length).toBe(1);
    });

    test("gives up on a hung transport after the flush timeout, not sooner", async () => {
      using _env = await useHungTransport();
      using time = new FakeTime();
      const { pending, state } = trackSettlement(
        captureServerError({ code: ErrorCode.DB_QUERY }),
      );
      await time.nextAsync();
      await time.tickAsync(1998);
      await time.runMicrotasks();
      expect(state.settled).toBe(false);
      await time.tickAsync(1);
      await time.runMicrotasks();
      expect(state.settled).toBe(false);
      await time.tickAsync(1);
      await time.runMicrotasks();
      expect(state.settled).toBe(true);
      await pending;
    });
  });

  describe("sendSentryTest", () => {
    test("returns false without loading Sentry when it is not configured", async () => {
      using _env = withEnv({ SENTRY_URL: undefined });
      expect(await sendSentryTest()).toBe(false);
      expect(fetchStub.calls.length).toBe(0);
    });

    test("sends a tagged test error with its stack trace", async () => {
      using _env = withEnv({ SENTRY_URL: DSN });
      expect(await sendSentryTest()).toBe(true);
      expect(fetchStub.calls.length).toBe(1);
      const body = firstFetchBody();
      assertStringIncludes(
        body,
        '"value":"Test Sentry notification from the admin debug page."',
      );
      assertStringIncludes(body, '"source":"admin-debug"');
      assertStringIncludes(body, '"test":"true"');
      assertStringIncludes(body, "stacktrace");
    });

    test("accepts only a 2xx Sentry response", async () => {
      using _env = withEnv({ SENTRY_URL: DSN });
      for (const [status, accepted] of [
        [199, false],
        [200, true],
        [299, true],
        [300, false],
        [403, false],
      ] as const) {
        fetchStub.restore();
        fetchStub = stubFetch(responseWithStatus(status));
        expect(await sendSentryTest()).toBe(accepted);
      }
    });

    test("returns false when the Sentry request fails", async () => {
      using _env = withEnv({ SENTRY_URL: DSN });
      fetchStub.restore();
      fetchStub = stubFetch(new Error("network failed"));
      expect(await sendSentryTest()).toBe(false);
      expect(fetchStub.calls.length).toBe(1);
    });

    test("keeps the result tied to its event", () =>
      withSentry(async () => {
        const client = Sentry.getClient();
        if (!client) throw new Error("Expected initialized Sentry client");
        let finishFetch = (_response: Response): void => {};
        fetchStub.restore();
        fetchStub = stubFetch(
          () =>
            new Promise<Response>((resolve) => {
              finishFetch = resolve;
            }),
        );
        const eventReady = Promise.withResolvers<Sentry.Event>();
        const stopCapturing = client.on("beforeSendEvent", (event) =>
          eventReady.resolve(event),
        );
        try {
          const { pending, state } = trackSettlement(sendSentryTest());
          const event = await eventReady.promise;
          client.emit(
            "afterSendEvent",
            { ...event, event_id: "another-event" },
            { statusCode: 200 },
          );
          await Promise.resolve();
          expect(state.settled).toBe(false);
          finishFetch(new Response(null, { status: 200 }));
          expect(await pending).toBe(true);
          using clearTimeoutSpy = spy(globalThis, "clearTimeout");
          client.emit("afterSendEvent", event, { statusCode: 200 });
          expect(clearTimeoutSpy.calls.length).toBe(0);
        } finally {
          stopCapturing();
        }
      }));

    test("returns false when the Sentry test times out", async () => {
      using _env = await useHungTransport();
      using time = new FakeTime();
      const { pending, state } = trackSettlement(sendSentryTest());
      await time.runMicrotasks();
      await time.tickAsync(1999);
      expect(state.settled).toBe(false);
      await time.tickAsync(1);
      await time.runMicrotasks();
      expect(state.settled).toBe(true);
      expect(await pending).toBe(false);
    });
  });
});
