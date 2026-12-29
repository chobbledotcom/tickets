import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { takePooledSiteForBuyer } from "#features/built-sites/claims.ts";
import {
  builtSites,
  createBuiltSite,
  findBuiltSiteById,
  getAssignableBuiltSites,
  insertBuiltSite,
  updateBuiltSite,
  updateBuiltSiteRenewalState,
} from "#features/built-sites/db.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { builtSiteFormInput } from "./fixtures.ts";

describeWithEnv("built-site update channel", { db: true }, () => {
  it("insertBuiltSite defaults the channel to release", async () => {
    await insertBuiltSite("Defaulted", "defaulted.b-cdn.net");
    expect((await builtSites.getAll())[0]?.updates).toBe("release");
  });

  it("insertBuiltSite stores an explicit channel", async () => {
    await insertBuiltSite(
      "Alpha Chan",
      "ac.b-cdn.net",
      "",
      "",
      false,
      "",
      "alpha",
    );
    expect((await builtSites.getAll())[0]?.updates).toBe("alpha");
  });

  it("CRUD insert defaults the channel to release", async () => {
    expect(
      await createBuiltSite(builtSiteFormInput({ name: "Crud Default" })),
    ).toMatchObject({ updates: "release" });
  });

  it("CRUD insert persists an explicit channel", async () => {
    const site = await createBuiltSite(
      builtSiteFormInput({ name: "Crud Beta", updates: "beta" }),
    );
    expect(site.updates).toBe("beta");
    expect((await builtSites.getAll())[0]?.updates).toBe("beta");
  });

  it("CRUD update changes the channel", async () => {
    const site = await createBuiltSite(builtSiteFormInput());
    expect(
      await updateBuiltSite(site.id, () => ({ updates: "alpha" })),
    ).toMatchObject({ updates: "alpha" });
  });

  it("CRUD update preserves the channel", async () => {
    const site = await createBuiltSite(builtSiteFormInput({ updates: "beta" }));
    expect(
      await updateBuiltSite(site.id, () => ({ name: "Renamed" })),
    ).toMatchObject({ name: "Renamed", updates: "beta" });
  });

  it("assigning a site preserves its channel", async () => {
    const row = await insertBuiltSite(
      "Assign Chan",
      "ach.b-cdn.net",
      "",
      "",
      true,
      "",
      "beta",
    );
    const pool = await getAssignableBuiltSites();
    expect((await takePooledSiteForBuyer(pool, 1, [2], 2)).kind).toBe(
      "claimed",
    );
    expect((await findBuiltSiteById(row.id))?.updates).toBe("beta");
  });

  it("updating renewal state preserves the channel", async () => {
    const row = await insertBuiltSite(
      "Renew Chan",
      "rch.b-cdn.net",
      "",
      "",
      false,
      "",
      "alpha",
    );
    await updateBuiltSiteRenewalState(row.id, {
      readOnlyFrom: "2027-01-01T00:00:00Z",
    });
    expect((await builtSites.getAll())[0]?.updates).toBe("alpha");
  });
});
