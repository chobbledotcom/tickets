import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { ADMIN_AREA_LOADERS } from "#features/admin/area-loaders.ts";
import { t, withMessageGroups } from "#i18n";
import { withColdMessages } from "#test-utils/i18n.ts";

it("catalog transfer loads while image copy stays unloaded", () =>
  withColdMessages(async () => {
    const area = ADMIN_AREA_LOADERS.catalogTransfer;

    const handlers = await withMessageGroups(
      area.messageGroupsFor("catalog"),
      area.load,
    );

    expect(handlers["GET /admin/catalog/import"]).toBeInstanceOf(Function);
    expect(() => t("images.column.thumbnail")).toThrow(
      'Missing translation for key "images.column.thumbnail"',
    );
  }));
