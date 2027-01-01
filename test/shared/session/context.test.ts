import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import type { AuthSession } from "#features/auth/index.ts";
import {
  getCachedSession,
  requireRequestSession,
  setCachedSession,
} from "#shared/session/context.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

const makeSession = (token = "tok"): AuthSession => ({
  adminLevel: "owner",
  token,
  userId: 1,
  wrappedDataKey: null,
});

describe("session-context", () => {
  describe("getCachedSession", () => {
    it("returns undefined outside a context", () => {
      expect(getCachedSession()).toBe(undefined);
    });

    it("returns undefined before session is resolved", () => {
      withRequestContext(() => {
        expect(getCachedSession()).toBe(undefined);
      });
    });

    it("returns null after caching null", () => {
      withRequestContext(() => {
        setCachedSession(null);
        expect(getCachedSession()).toBeNull();
      });
    });

    it("returns session after caching a session", () => {
      const session = makeSession();
      withRequestContext(() => {
        setCachedSession(session);
        expect(getCachedSession()).toBe(session);
      });
    });
  });

  describe("requireRequestSession", () => {
    it("throws outside a request context", () => {
      expect(() => requireRequestSession()).toThrow(
        "Request session is not active",
      );
    });

    it("throws when the cached session is null", () => {
      withRequestContext(() => {
        setCachedSession(null);
        expect(() => requireRequestSession()).toThrow(
          "Request session is not active",
        );
      });
    });

    it("returns the active cookie or API-key session", () => {
      const cookieSession = makeSession("cookie-tok");
      const apiKeySession = makeSession("api-tok");
      withRequestContext(() => {
        setCachedSession(cookieSession, "cookie");
        expect(requireRequestSession()).toBe(cookieSession);
        setCachedSession(apiKeySession, "apiKey");
        expect(requireRequestSession()).toBe(apiKeySession);
      });
    });
  });

  describe("setCachedSession", () => {
    it("is a no-op outside a context", () => {
      setCachedSession(makeSession());
      expect(getCachedSession()).toBe(undefined);
    });
  });

  describe("runWithSessionContext", () => {
    it("isolates contexts between nested runs", () => {
      const outer = makeSession("outer");
      const inner = makeSession("inner");

      withRequestContext(() => {
        setCachedSession(outer);

        withRequestContext(() => {
          expect(getCachedSession()).toBe(undefined);
          setCachedSession(inner);
          expect(getCachedSession()!.token).toBe("inner");
        });

        expect(getCachedSession()!.token).toBe("outer");
      });
    });

    it("returns the value from the wrapped function", async () => {
      const result = await withRequestContext(() => 42);
      expect(result).toBe(42);
    });

    it("isolates concurrent async flows that interleave their awaits", async () => {
      // The security-critical property: two requests in flight at once must each
      // only ever see their own session, even when their awaits interleave on
      // the event loop. A leak here would let one request read another's
      // session (and thus derive another user's private key).
      const flow = (token: string, delayMs: number): Promise<string> =>
        withRequestContext(async () => {
          setCachedSession(makeSession(token));
          // Yield control so the other flow runs between setup and read.
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          return getCachedSession()!.token;
        });

      const [first, second] = await Promise.all([
        flow("request-a", 10),
        flow("request-b", 1),
      ]);

      expect(first).toBe("request-a");
      expect(second).toBe("request-b");
    });
  });
});
