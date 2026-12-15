import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { resetDemoMode } from "#shared/demo/mode.ts";
import {
  matchingPublicPageTagOrNull,
  publicPageTag,
  publicPageTagContext,
  publicPageVariantOrNull,
} from "#shared/public-page-etag.ts";
import { requireValue } from "#shared/required-value.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

const variant = (path: string, init?: RequestInit): string | null => {
  const url = new URL(path, "https://tickets.example");
  return publicPageVariantOrNull(new Request(url, init), url);
};

const context = (path: string, locale = "en", revision = "42"): string =>
  publicPageTagContext(
    requireValue(variant(path), "Expected an anonymous page"),
    locale,
    revision,
  );

describe("anonymous public browsing variants", () => {
  it("keeps each public route and each selected calendar day distinct", () => {
    const paths = [
      "/",
      "/terms",
      "/contact",
      "/reviews",
      "/news",
      "/news/another+post",
      "/page/more_details",
      "/sitemap.xml",
      "/feeds/news.rss",
      "/feeds/listings.ics",
      "/feeds/listings.rss",
      "/category/full-day",
      "/category/full-day?date=2028-02-29",
      "/listings",
      "/listings?date=2028-02-29",
      "/listings?date=2028-03-01",
      "/order",
      "/order?start_date=2028-02-29",
    ];
    const variants = paths.map((path) =>
      requireValue(variant(path), `Expected an anonymous page at ${path}`),
    );
    expect(new Set(variants).size).toBe(paths.length);
  });

  it("keeps the requested path but decodes the one date field", () => {
    for (const path of ["/listings/", "/category/full-day//"]) {
      expect(variant(`${path}?%64ate=2028-02-29`)).toBe(
        `https://tickets.example${path}?date=2028-02-29`,
      );
    }
  });

  it("never shares a form, token, private feed or ambiguous date", () => {
    for (const path of [
      "/admin",
      "/ticket/day",
      "/order/availability",
      "/order?select_package_7=1",
      "/order?order=listing:7",
      "/order?start_date=2028-02-29&select_7=1",
      "/order?date=2028-02-29",
      "/listings?start_date=2028-02-29",
      "/listings?date=2027-02-29",
      "/listings?date=",
      "/listings?date=2028-02-29&date=2028-03-01",
      "/listings?date=2028-02-29&token=private",
      "/terms?date=2028-02-29",
      "/category",
      "/category/full-day?start_date=2028-02-29",
      "/category/full-day?date=2028-02-29&date=2028-02-29",
      "/category/full-day/sessions",
      "/category/:slug",
      "/news/post?date=2028-02-29",
      "/page/post?date=2028-02-29",
      "/page/with%2Fslash",
      "/sitemap-xml",
      "/feeds/listingsXics",
      "/caldav/events.ics",
      "/feeds/listings.rss?token=private",
      "/page/_bad",
      "/news/post/extra",
      "/?iframe=true",
      "/contact?success=1",
    ]) {
      expect(variant(path)).toBeNull();
    }
  });

  it("bypasses even empty credential headers and non-GET requests", () => {
    for (const name of ["Cookie", "Authorization", "Proxy-Authorization"]) {
      expect(variant("/terms", { headers: { [name]: "" } })).toBeNull();
    }
    for (const method of ["POST", "HEAD"]) {
      expect(variant("/terms", { method })).toBeNull();
    }
  });
});

describeWithEnv("public HTTP validators", { encryptionKey: true }, () => {
  const page = "/listings?date=2028-02-29";
  const deadline = 2_000_000_000_000;

  it("accepts weak or strong matches in a list with quoted commas", () => {
    const key = context(page);
    const tag = publicPageTag(key, deadline);
    const expected = { deadline, tag };
    const strong = tag.replace(/^W\//, "");
    const expired = publicPageTag(key, deadline - 1);
    const altered = tag.replace(String(deadline), String(deadline + 1));
    for (const list of [
      tag,
      strong,
      ` , "a,b", ${strong}, W/"other" , `,
      `${expired}, ${altered}, ${strong}`,
    ]) {
      expect(matchingPublicPageTagOrNull(list, key, deadline - 1)).toEqual(
        expected,
      );
    }
    for (const list of [null, "*", `*, ${tag}`, `"x" ${tag}`, `bad, ${tag}`]) {
      expect(matchingPublicPageTagOrNull(list, key, deadline - 1)).toBeNull();
    }
  });

  it("refuses expired and edited deadlines but accepts a signed open end", () => {
    const key = context(page);
    const tag = publicPageTag(key, deadline);
    expect(matchingPublicPageTagOrNull(tag, key, deadline)).toBeNull();
    const altered = tag.replace(String(deadline), String(deadline + 1));
    expect(matchingPublicPageTagOrNull(altered, key, deadline)).toBeNull();
    const open = publicPageTag(key, Number.POSITIVE_INFINITY);
    expect(matchingPublicPageTagOrNull(open, key, deadline)).toEqual({
      deadline: Number.POSITIVE_INFINITY,
      tag: open,
    });
  });

  it("rejects a tag after an environment change without a database write", () => {
    using _initial = withEnv({
      BOTPOISON_PUBLIC_KEY: undefined,
      BOTPOISON_SECRET_KEY: undefined,
      DEMO_MODE: undefined,
      GUIDE_VIDEOS: undefined,
      READ_ONLY_FROM: undefined,
      UPDATE_IN_PROGRESS: undefined,
    });
    resetDemoMode();
    try {
      const tag = publicPageTag(context(page), Number.POSITIVE_INFINITY);
      const changes: Record<string, string>[] = [
        { BOTPOISON_PUBLIC_KEY: "public", BOTPOISON_SECRET_KEY: "private" },
        { DEMO_MODE: "true" },
        {
          GUIDE_VIDEOS: '{"guide":{"video":"https://video.example/demo.mp4"}}',
        },
        { READ_ONLY_FROM: "2040-01-01" },
        { UPDATE_IN_PROGRESS: "1" },
      ];
      for (const change of changes) {
        using _changed = withEnv(change);
        resetDemoMode();
        expect(
          matchingPublicPageTagOrNull(tag, context(page), deadline),
        ).toBeNull();
      }
    } finally {
      resetDemoMode();
    }
  });

  it("never reuses proof of an existing page for another representation", () => {
    const tag = publicPageTag(context(page), Number.POSITIVE_INFINITY);
    for (const other of [
      context("/news/gone"),
      context("/listings?date=2028-03-01"),
      context(`https://elsewhere.example${page}`),
      context(page, "fr"),
      context(page, "en", "43"),
    ]) {
      expect(matchingPublicPageTagOrNull(tag, other, deadline)).toBeNull();
    }
  });
});
