import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { parseSiteDataBlob } from "#features/built-sites/blob.ts";
import {
  hasAssignedBuiltSite,
  takePooledSiteForBuyer,
} from "#features/built-sites/claims.ts";
import {
  builtSites,
  createBuiltSite,
  findBuiltSiteById,
  getAssignableBuiltSites,
  getBuiltSiteByRenewalTokenIndex,
  insertBuiltSite,
  updateBuiltSite,
  updateBuiltSiteRenewalState,
} from "#features/built-sites/db.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("assignable built sites", { db: true }, () => {
  it("insertBuiltSite stores the assignable flag", async () => {
    await insertBuiltSite("Assignable Site", "a.b-cdn.net", "", "", true);
    expect((await builtSites.getAll())[0]?.assignable).toBe(true);
  });

  it("insertBuiltSite defaults to not assignable", async () => {
    await insertBuiltSite("Default Site", "d.b-cdn.net");
    expect((await builtSites.getAll())[0]?.assignable).toBe(false);
  });

  it("getAssignableBuiltSites filters to assignable sites", async () => {
    await insertBuiltSite("Site A", "a.b-cdn.net", "", "", true);
    await insertBuiltSite("Site B", "b.b-cdn.net", "", "", false);
    await insertBuiltSite("Site C", "c.b-cdn.net", "", "", true);
    expect((await getAssignableBuiltSites()).map(({ name }) => name)).toEqual([
      "Site A",
      "Site C",
    ]);
  });
  it("hasAssignedBuiltSite reads the buyer's assignment", async () => {
    await insertBuiltSite("Assigned", "assigned.b-cdn.net", "", "", true);
    const pool = await getAssignableBuiltSites();

    expect(await hasAssignedBuiltSite(42, [7])).toBe(false);
    await takePooledSiteForBuyer(pool, 42, [7], 7);
    expect(await hasAssignedBuiltSite(42, [7])).toBe(true);
    expect(await hasAssignedBuiltSite(42, [8])).toBe(false);
  });

  it("unassigned sites have null assignment ids", async () => {
    await insertBuiltSite("Unassigned", "u.b-cdn.net", "", "", true);
    expect((await builtSites.getAll())[0]).toMatchObject({
      assignedAttendeeId: null,
      assignedListingId: null,
    });
  });
});

describeWithEnv("built-site renewal storage", { db: true }, () => {
  it("new sites have empty renewal state", async () => {
    await insertBuiltSite("Renewal Site", "renewal.b-cdn.net");
    expect((await builtSites.getAll())[0]).toMatchObject({
      readOnlyFrom: "",
      renewalToken: null,
      renewalTokenIndex: null,
    });
  });

  it("getBuiltSiteByRenewalTokenIndex returns the matching site", async () => {
    const row = await insertBuiltSite("Token Site", "token.b-cdn.net");
    await updateBuiltSiteRenewalState(row.id, {
      readOnlyFrom: "2026-07-01T00:00:00Z",
      renewalToken: "raw-token-123",
      renewalTokenIndex: "test-index-abc",
    });
    expect(
      await getBuiltSiteByRenewalTokenIndex("test-index-abc"),
    ).toMatchObject({
      name: "Token Site",
      readOnlyFrom: "2026-07-01T00:00:00Z",
    });
  });

  it("getBuiltSiteByRenewalTokenIndex returns null when no site matches", async () => {
    expect(await getBuiltSiteByRenewalTokenIndex("nonexistent")).toBeNull();
  });

  it("multiple sites may have a null renewal index", async () => {
    await insertBuiltSite("Site 1", "s1.b-cdn.net");
    await insertBuiltSite("Site 2", "s2.b-cdn.net");
    expect(
      (await builtSites.getAll())
        .filter(({ renewalTokenIndex }) => renewalTokenIndex === null)
        .map(({ name }) => name),
    ).toEqual(["Site 1", "Site 2"]);
  });

  it("legacy blobs omit the renewal token", () => {
    const parsed = parseSiteDataBlob(
      JSON.stringify({ n: "Old Site", u: "old.b-cdn.net", v: 1 }),
    );
    expect(Object.keys(parsed)).not.toContain("rt");
  });

  it("CRUD edits preserve renewal state", async () => {
    const site = await createBuiltSite({
      assignable: false,
      dbToken: "",
      dbUrl: "",
      hostingId: "100",
      name: "Token Preserve",
      siteUrl: "preserve.b-cdn.net",
    });
    await updateBuiltSiteRenewalState(site.id, {
      readOnlyFrom: "2026-08-01T00:00:00Z",
      renewalToken: "secret-token",
      renewalTokenIndex: "idx-123",
    });
    expect(
      await updateBuiltSite(site.id, () => ({
        name: "Token Preserve Updated",
      })),
    ).toMatchObject({
      name: "Token Preserve Updated",
      readOnlyFrom: "2026-08-01T00:00:00Z",
      renewalToken: "secret-token",
      renewalTokenIndex: "idx-123",
    });
  });

  it("updateBuiltSiteRenewalState updates selected fields", async () => {
    const row = await insertBuiltSite("Renewal Update", "ru.b-cdn.net");
    await updateBuiltSiteRenewalState(row.id, {
      readOnlyFrom: "2027-01-01T00:00:00Z",
    });
    await updateBuiltSiteRenewalState(row.id, {
      renewalToken: "tok-456",
      renewalTokenIndex: "idx-456",
    });
    expect(await getBuiltSiteByRenewalTokenIndex("idx-456")).toMatchObject({
      readOnlyFrom: "2027-01-01T00:00:00Z",
      renewalToken: "tok-456",
      renewalTokenIndex: "idx-456",
    });
  });

  it("an empty renewal index remains an empty string", async () => {
    const row = await insertBuiltSite("Empty Index", "empty-index.b-cdn.net");
    await updateBuiltSiteRenewalState(row.id, { renewalTokenIndex: "" });
    expect((await findBuiltSiteById(row.id))?.renewalTokenIndex).toBe("");
  });

  it("an empty renewal token clears the stored token", async () => {
    const row = await insertBuiltSite("Empty Token", "empty-token.b-cdn.net");
    await updateBuiltSiteRenewalState(row.id, {
      renewalToken: "stored-token",
    });

    await updateBuiltSiteRenewalState(row.id, { renewalToken: "" });

    expect((await findBuiltSiteById(row.id))?.renewalToken).toBeNull();
  });
});
