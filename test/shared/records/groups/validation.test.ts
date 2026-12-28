/** The checks that stop a bad group save. */

import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  soldHiddenPackageErrorPart,
  validateGroupWithPackage,
} from "#features/groups/record.ts";
import { t } from "#i18n";
import {
  groupInput,
  soldPackage,
} from "#test/features/admin/groups/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createGroupOfOneChild,
  createHiddenPackageGroup,
  createTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import { readTestPart } from "#test-utils/record-queries.ts";

describeWithEnv("admin group validation", { db: true }, () => {
  it("rejects a name another group already uses", async () => {
    const existing = await createTestGroup({ name: "Taken name" });

    expect(
      await validateGroupWithPackage(await groupInput({ name: existing.name })),
    ).toBe(t("error.name_in_use"));
  });

  it("rejects a slug another group already uses", async () => {
    const existing = await createTestGroup({ name: "Slug owner" });

    expect(
      await validateGroupWithPackage(await groupInput({ slug: existing.slug })),
    ).toBe(t("error.slug_in_use_group"));
  });

  it("accepts a group whose name and slug are free", async () => {
    expect(await validateGroupWithPackage(await groupInput())).toBeNull();
  });

  it("accepts the group's own name and slug when editing it", async () => {
    const group = await createTestGroup({ name: "Self edit" });

    expect(
      await validateGroupWithPackage(
        await groupInput({ name: group.name, slug: group.slug }),
        group.id,
      ),
    ).toBeNull();
  });

  it("rejects making a group a package when a member cannot be one", async () => {
    const group = await createGroupOfOneChild({
      child: "Package child",
      group: "Would be package",
      parent: "Package parent",
    });

    const error = await validateGroupWithPackage(
      await groupInput({ isPackage: true, name: group.name, slug: group.slug }),
      group.id,
    );
    assertStringIncludes(error ?? "", "Package child");
  });

  it("a visible package with no bookings can be un-packaged", async () => {
    const group = await createTestGroup({ isPackage: true, name: "Visible" });

    expect(await readTestPart(soldHiddenPackageErrorPart(group.id))).toBeNull();
  });

  it("a hidden package with no bookings can be un-packaged", async () => {
    const group = await createHiddenPackageGroup("Hidden unsold");

    expect(await readTestPart(soldHiddenPackageErrorPart(group.id))).toBeNull();
  });

  it("a plain group is never blocked by the hidden-package check", async () => {
    const group = await createTestGroup({ name: "Plain" });

    expect(await readTestPart(soldHiddenPackageErrorPart(group.id))).toBeNull();
  });

  it("a hidden package with sold tickets cannot be un-packaged", async () => {
    const group = await soldPackage("Hidden sold", true);

    expect(await readTestPart(soldHiddenPackageErrorPart(group.id))).toBe(
      t("error.sold_hidden_package"),
    );
  });

  it("a visible package with sold tickets can be un-packaged", async () => {
    const group = await soldPackage("Visible sold", false);

    expect(await readTestPart(soldHiddenPackageErrorPart(group.id))).toBeNull();
  });

  it("a sold hidden package cannot be un-packaged by an edit", async () => {
    const group = await soldPackage("Hidden leaving", true);

    expect(
      await validateGroupWithPackage(
        await groupInput({
          isPackage: false,
          name: group.name,
          slug: group.slug,
        }),
        group.id,
      ),
    ).toBe(t("error.sold_hidden_package"));
  });

  it("a sold hidden package may stay a package", async () => {
    const group = await soldPackage("Hidden staying", true);

    expect(
      await validateGroupWithPackage(
        await groupInput({
          isPackage: true,
          name: group.name,
          slug: group.slug,
        }),
        group.id,
      ),
    ).toBeNull();
  });
});
