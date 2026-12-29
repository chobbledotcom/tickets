import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { returnsNext, spy } from "@std/testing/mock";
import { hmacHash } from "#crypto/hashing.ts";
import { records } from "#db/record-table.ts";
import { freshSlugs, isSlugTakenAnywhere } from "#db/slug-registry.ts";
import { createSitePage, updateSitePage } from "#features/site-pages/db.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";

const pageInput = (name: string, slug: string) => ({
  content: `The ${name} body.`,
  hidden: false,
  metaDescription: `${name} description`,
  metaTitle: `${name} title`,
  name,
  slug,
});

const makePage = async (slug: string) =>
  records.site_pages.insert({
    name: `Name ${slug}`,
    slug,
    slugIndex: await hmacHash(slug),
    sortOrder: 0,
  });

describeWithEnv("db > slug-registry", { db: true }, () => {
  it("a free slug is not taken", async () => {
    expect(await isSlugTakenAnywhere("nothing-here")).toBe(false);
  });

  it("detects a slug owned by a listing, a group, or a page", async () => {
    const listing = await createTestListing({ name: "L" });
    await createTestGroup({ name: "G", slug: "group-slug" });
    await makePage("page-slug");
    expect(await isSlugTakenAnywhere(listing.slug)).toBe(true);
    expect(await isSlugTakenAnywhere("group-slug")).toBe(true);
    expect(await isSlugTakenAnywhere("page-slug")).toBe(true);
  });

  it("exclude skips the named row so it can keep its own slug", async () => {
    const page = await makePage("keep");
    // Excluding the page itself frees the slug (only that row owns it)…
    expect(
      await isSlugTakenAnywhere("keep", { id: page.id, table: "site_pages" }),
    ).toBe(false);
    // …but excluding an unrelated table's row does not (the page still owns it).
    expect(
      await isSlugTakenAnywhere("keep", { id: 999, table: "listings" }),
    ).toBe(true);
  });

  it("the shared update names a missing row and a slug another page owns", async () => {
    const mine = await createSitePage(pageInput("My Page", "mine"));
    const other = await createSitePage(pageInput("Other Page", "other"));
    expect(mine.ok).toBe(true);
    expect(other.ok).toBe(true);

    const missing = await updateSitePage(-1, pageInput("Ghost Page", "ghost"));
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error).toBe("notFound");
    }

    const taken =
      mine.ok && other.ok
        ? await updateSitePage(mine.value.id, pageInput("My Page", "other"))
        : null;
    expect(taken?.ok).toBe(false);
    if (taken && !taken.ok) {
      expect(taken.error).toBe("slugTaken");
    }
  });

  it("gives each row a distinct slug outside the shared namespace", async () => {
    expect(await freshSlugs(0)).toEqual([]);
    const listing = await createTestListing({ name: "Batched" });
    const group = await createTestGroup({ name: "Group" });
    await makePage("page");
    const candidates = returnsNext([
      listing.slug,
      "free",
      "free",
      group.slug,
      "page",
      "free",
      "local",
      "local",
      "first",
      "second",
    ]);
    expect(await freshSlugs(2, candidates)).toEqual([
      { slug: "first", slugIndex: await hmacHash("first") },
      { slug: "second", slugIndex: await hmacHash("second") },
    ]);
  });

  it("stops after ten attempts when the site holds every candidate", async () => {
    await makePage("taken");
    const candidate = spy(() => "taken");
    await expect(freshSlugs(1, candidate)).rejects.toThrow(
      "Failed to generate unique slugs",
    );
    expect(candidate.calls).toHaveLength(10);
  });
});
