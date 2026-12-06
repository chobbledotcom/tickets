import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { bugsConfig, parseIssueRef } from "#scripts/bugs-lib.ts";
import { BASE, ISSUE_ID } from "./support.ts";

describe("parseIssueRef", () => {
  it("extracts the issue id from an issue page URL", () => {
    expect(
      parseIssueRef(`https://bugs.chobble.com/issues/issue/${ISSUE_ID}/`),
    ).toBe(ISSUE_ID);
  });

  it("extracts the issue id from a markdown summary URL", () => {
    expect(parseIssueRef(`${BASE}/issues/issue/${ISSUE_ID}/md/`)).toBe(
      ISSUE_ID,
    );
  });

  it("passes a bare issue id through", () => {
    expect(parseIssueRef(ISSUE_ID)).toBe(ISSUE_ID);
  });

  it("passes a friendly issue id through", () => {
    expect(parseIssueRef("TIC-1")).toBe("TIC-1");
  });

  it("refuses a URL that holds no issue id", () => {
    expect(() => parseIssueRef(`${BASE}/projects/`)).toThrow(
      "No issue id found",
    );
  });
});

describe("bugsConfig", () => {
  const env = (values: Record<string, string>) => (key: string) => values[key];

  it("reads SENTRY_BASE_URL and strips the trailing slash", () => {
    expect(
      bugsConfig(env({ SENTRY_API_KEY: "k", SENTRY_BASE_URL: `${BASE}/` })),
    ).toEqual({ apiKey: "k", baseUrl: BASE, origin: BASE });
  });

  it("falls back to SENTRY_BASE", () => {
    expect(bugsConfig(env({ SENTRY_API_KEY: "k", SENTRY_BASE: BASE }))).toEqual(
      { apiKey: "k", baseUrl: BASE, origin: BASE },
    );
  });

  it("an empty SENTRY_BASE_URL falls through to SENTRY_BASE", () => {
    expect(
      bugsConfig(
        env({
          SENTRY_API_KEY: "k",
          SENTRY_BASE: BASE,
          SENTRY_BASE_URL: "",
        }),
      ),
    ).toEqual({ apiKey: "k", baseUrl: BASE, origin: BASE });
  });

  it("accepts an http base URL on a local network host", () => {
    expect(
      bugsConfig(
        env({ SENTRY_API_KEY: "k", SENTRY_BASE_URL: "http://127.0.0.1:8080" }),
      ),
    ).toEqual({
      apiKey: "k",
      baseUrl: "http://127.0.0.1:8080",
      origin: "http://127.0.0.1:8080",
    });
  });

  it("refuses a public http base URL", () => {
    expect(() =>
      bugsConfig(
        env({
          SENTRY_API_KEY: "k",
          SENTRY_BASE_URL: "http://bugs.example.com",
        }),
      ),
    ).toThrow("must use HTTPS outside a local network");
  });

  it("refuses a query in the base URL", () => {
    expect(() =>
      bugsConfig(
        env({ SENTRY_API_KEY: "k", SENTRY_BASE_URL: `${BASE}/?view=all` }),
      ),
    ).toThrow("must not contain a query or fragment");
  });

  it("refuses a fragment in the base URL", () => {
    expect(() =>
      bugsConfig(env({ SENTRY_API_KEY: "k", SENTRY_BASE_URL: `${BASE}/#top` })),
    ).toThrow("must not contain a query or fragment");
  });

  it("refuses to run without a base URL", () => {
    expect(() => bugsConfig(env({ SENTRY_API_KEY: "k" }))).toThrow(
      "Set SENTRY_BASE_URL",
    );
  });

  it("refuses to run without an API key", () => {
    expect(() => bugsConfig(env({ SENTRY_BASE_URL: BASE }))).toThrow(
      "Set SENTRY_API_KEY",
    );
  });

  it("refuses a base URL that is not a URL", () => {
    expect(() =>
      bugsConfig(env({ SENTRY_API_KEY: "k", SENTRY_BASE_URL: "bugs" })),
    ).toThrow("is not a URL");
  });

  it("refuses a base URL that is not http or https", () => {
    expect(() =>
      bugsConfig(
        env({
          SENTRY_API_KEY: "k",
          SENTRY_BASE_URL: "ftp://bugs.example.com",
        }),
      ),
    ).toThrow("must be an http or https URL");
  });
});
