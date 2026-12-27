import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { encrypt } from "#crypto/encryption.ts";
import { countRows, execute, withTransaction } from "#db/client.ts";
import { sql, sqlLiteral, sqlName } from "#db/sql.ts";
import { requireRowsTx } from "#features/admin/catalog-transfer/bundle.ts";
import { expectActivityLogged } from "#test-utils/activity-log.ts";
import { expectFlashRedirect } from "#test-utils/assertions/requests.ts";
import { assertJson } from "#test-utils/assertions.ts";
import { importUpload } from "#test-utils/catalog-import.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestGroup } from "#test-utils/db-helpers/groups.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import { racedBy } from "#test-utils/record-queries.ts";
import { adminGet } from "#test-utils/session.ts";

type ImportedRow = { id: number; name: string; slug: string };

const references = [
  {
    create: createTestListing,
    field: "listing",
    kind: "parent listing",
    links: "listing_parents",
    path: "listing",
    relation: (name: string) => ({ parents: [name] }),
    table: "listings",
  },
  {
    create: createTestGroup,
    field: "group",
    kind: "group",
    links: "group_listings",
    path: "groups",
    relation: (name: string) => ({ groups: [{ group: name }] }),
    table: "groups",
  },
] as const;

describeWithEnv("bundle write guards", { db: true }, () => {
  it("requireRowsTx passes for existing rows and throws for a vanished one", async () => {
    const stored = await createTestListing({ name: "Guarded" });
    const storedId = stored.id;
    await withTransaction(async (tx) => {
      await requireRowsTx(
        tx,
        "listings",
        [storedId],
        "catalog_transfer.member_missing",
      );
      await expect(
        requireRowsTx(
          tx,
          "listings",
          [storedId, 999999999],
          "catalog_transfer.member_missing",
        ),
      ).rejects.toThrow("no longer exists");
      // No ids: nothing to check.
      await requireRowsTx(
        tx,
        "listings",
        [],
        "catalog_transfer.member_missing",
      );
    });
  });

  for (const reference of references) {
    const { create, field, kind, links, path, relation, table } = reference;
    const exportedName = async (id: number): Promise<string> => {
      const exported = await assertJson(
        adminGet(`/admin/${path}/${id}/export.json`),
        200,
      );
      return exported[field].name;
    };

    it(`refuses the whole bundle when a ${field} takes the other kind's name before the write`, async () => {
      const row = await create({ name: "Original" });
      const target = field === "listing" ? "New group" : "New listing";
      const winner = target.toUpperCase();
      const sealed = await encrypt(winner);
      const response = await racedBy(
        () =>
          execute(
            sql`UPDATE ${sqlName(table)} SET name = ${sealed} WHERE id = ${row.id}`,
          ),
        () =>
          importUpload({
            groups: [{ group: { name: "New group" } }],
            kind: "bundle",
            listings: [{ listing: { maxAttendees: 5, name: "New listing" } }],
            version: 1,
          }),
      );
      await expectFlashRedirect(
        "/admin/catalog/import",
        `A listing or group named "${target}" already exists — rename or remove it before importing.`,
        false,
      )(response);
      expect(await countRows("groups")).toBe(field === "group" ? 1 : 0);
      expect(await countRows("listings")).toBe(field === "listing" ? 1 : 0);
      expect(await exportedName(row.id)).toBe(winner);
    });

    it(`rolls back when one ${kind} vanishes during import`, async () => {
      const name = `Vanishing ${kind}`;
      const row = await create({ name });
      const rowCounts = () =>
        Promise.all([
          countRows("listings"),
          countRows("groups"),
          countRows(links),
        ]);
      const before = await rowCounts();
      // Delete the referenced row after name resolution, inside the write.
      await execute(
        sql`CREATE TRIGGER delete_import_reference AFTER INSERT ON listings
          BEGIN DELETE FROM ${sqlName(table)} WHERE id = ${sqlLiteral(row.id)}; END`,
      );

      const response = await importUpload({
        kind: "listing",
        listing: { maxAttendees: 2, name: "Imported listing" },
        ...relation(name),
        version: 1,
      });
      await expectFlashRedirect(
        "/admin/catalog/import",
        `A ${kind} used by this import no longer exists. Please import again.`,
        false,
      )(response);
      expect(await rowCounts()).toEqual(before);
      expect(await exportedName(row.id)).toBe(name);
    });
  }

  it("imports the named members and parent with distinct booking addresses", async () => {
    const response = await importUpload({
      groups: [{ group: { name: "Bundle Day" }, members: [] }],
      kind: "bundle",
      listings: [
        {
          groups: [{ group: "Bundle Day" }],
          listing: { maxAttendees: 10, name: "Bundle Act 1", unitPrice: 500 },
          parents: [],
        },
        {
          groups: [],
          listing: { maxAttendees: 10, name: "Bundle Act 2", unitPrice: 700 },
          parents: ["Bundle Act 1"],
        },
      ],
      version: 1,
    });
    await expectFlashRedirect(
      "/admin/listings",
      "2 listings and 1 group imported.",
    )(response);
    await expectActivityLogged(
      "Bundle import: 2 listings and 1 groups created",
    );

    const { listings } = await assertJson<{ listings: ImportedRow[] }>(
      adminGet("/api/admin/listings"),
      200,
    );
    const { groups } = await assertJson<{ groups: ImportedRow[] }>(
      adminGet("/api/admin/groups"),
      200,
    );
    expect(listings.map((row) => row.name).toSorted()).toEqual([
      "Bundle Act 1",
      "Bundle Act 2",
    ]);
    expect(groups.map((row) => row.name)).toEqual(["Bundle Day"]);
    const slugs = [...listings, ...groups].map((row) => row.slug);
    expect(new Set(slugs).size).toBe(3);
    const child = listings.find((row) => row.name === "Bundle Act 2")!;
    const exported = await assertJson(
      adminGet(`/admin/listing/${child.id}/export.json`),
      200,
    );
    expect(exported.parents).toEqual(["Bundle Act 1"]);
    const day = await assertJson(
      adminGet(`/admin/groups/${groups[0]!.id}/export.json`),
      200,
    );
    expect(day.members).toEqual([{ listing: "Bundle Act 1" }]);
  });

  it("shows each rejected item and creates nothing", async () => {
    const existing = await createTestListing({ name: "Bundle Clash" });
    const response = await importUpload({
      kind: "bundle",
      listings: [
        { listing: { maxAttendees: 5, name: existing.name } },
        {
          listing: { maxAttendees: 3, name: "Orphan" },
          parents: ["Missing parent"],
        },
        { listing: { maxAttendees: 2, name: "Valid sibling" } },
      ],
      version: 1,
    });
    await expectFlashRedirect(
      "/admin/catalog/import",
      'No records were created. Please fix these problems and upload the file again: "Bundle Clash": A listing or group named "Bundle Clash" already exists — rename or remove it before importing.; "Orphan": No listing named "Missing parent" exists — it must already exist to import this reference.',
      false,
    )(response);
    const { listings } = await assertJson<{ listings: ImportedRow[] }>(
      adminGet("/api/admin/listings"),
      200,
    );
    expect(listings.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: existing.id, name: existing.name },
    ]);
  });
});
