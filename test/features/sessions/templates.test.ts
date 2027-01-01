import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it } from "@std/testing/bdd";
import type { TokenHash } from "#crypto/sealed.ts";
import { adminSessionsPage } from "#features/sessions/templates.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import type { Session } from "#types";

const mkSession = (token: string): Session => ({
  csrfToken: "csrf",
  expires: Date.now() + 86400000,
  // Hand-crafted stored token hash — test fixture cast.
  token: token as TokenHash,
  userId: 1,
  wrappedDataKey: null,
});

const sessionsPage = (sessions: Session[], tokenHash: string): string =>
  withOwnerRole(() => adminSessionsPage(sessions, tokenHash));

describe("adminSessionsPage", () => {
  beforeAll(setupAdminPageTest);

  it("renders session rows", () => {
    const sessions = [
      {
        csrfToken: "csrf1",
        expires: Date.now() + 86400000,
        // Hand-crafted stored token hash — test fixture cast.
        token: "abcdefghijklmnop" as TokenHash,
        userId: 1,
        wrappedDataKey: null,
      },
      {
        csrfToken: "csrf2",
        expires: Date.now() + 86400000,
        // Hand-crafted stored token hash — test fixture cast.
        token: "qrstuvwxyz123456" as TokenHash,
        userId: 2,
        wrappedDataKey: null,
      },
    ];
    const html = sessionsPage(sessions, "abcdefghijklmnop");
    expectIncludesAll(html, ["abcdefgh...", "qrstuvwx...", "Current"]);
  });

  it("renders empty state when no sessions", () => {
    const html = sessionsPage([], "some-token");
    assertStringIncludes(html, "No sessions");
  });

  it("marks the row that matches the current token as current", () => {
    const s = mkSession("abcdefghijklmnop");
    const html = sessionsPage([s], s.token);
    assertStringIncludes(html, "Current");
  });

  it("does not mark a row whose token is not the current one", () => {
    const s = mkSession("abcdefghijklmnop");
    const html = sessionsPage([s], "a-different-token");
    assert(!html.includes("Current"));
  });

  it("shows the logout-others control with the count of other sessions", () => {
    const current = mkSession("aaaaaaaaaaaaaaaa");
    const html = sessionsPage(
      [current, mkSession("bbbbbbbbbbbbbbbb"), mkSession("cccccccccccccccc")],
      current.token,
    );
    // Two sessions other than the current one.
    assertStringIncludes(html, "Log out of all other sessions (2)");
  });

  it("hides the logout-others control when there are no other sessions", () => {
    const s = mkSession("aaaaaaaaaaaaaaaa");
    const html = sessionsPage([s], s.token);
    assert(!html.includes("Log out of all other sessions"));
  });
});
