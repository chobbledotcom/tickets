import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { getSessionCookieName } from "#shared/cookies.ts";
import { sessionCookie } from "#test/specs/support/evidence.ts";

const browserWithCookies = (cookies: ReadonlyMap<string, string>) => ({
  debugCookies: () => new Map(cookies),
});

describe("sessionCookie", () => {
  it("returns only the configured admin session cookie", () => {
    const name = getSessionCookieName();

    expect(
      sessionCookie(
        browserWithCookies(
          new Map([
            ["theme", "dark"],
            [name, "editor-session"],
          ]),
        ),
      ),
    ).toBe(`${name}=editor-session`);
  });

  it("refuses a browser without an admin session cookie", () => {
    expect(() => sessionCookie(browserWithCookies(new Map()))).toThrow(
      "The browser has no admin session cookie",
    );
  });
});
