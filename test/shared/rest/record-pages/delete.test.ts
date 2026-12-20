/**
 * The record delete pages: the confirmation label, the delete outcomes, and
 * the landing and flash a page can override.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { t } from "#i18n";
import type { RouteTable } from "#routes/admin/route-tables.ts";
import {
  expectFormError,
  expectRedirectWithFlash,
} from "#test-utils/assertions/redirect.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  deleteAs,
  pagesFor,
  pagesForRecord,
  testLandings,
} from "#test-utils/record-pages.ts";

const mismatch = (label: string): string =>
  t("common.confirm_mismatch", {
    lower: label.toLowerCase(),
    suffix: " deletion",
    thing: label,
  });

const inUse = {
  remove: () =>
    Promise.resolve({ kind: "refused" as const, message: "In use" }),
};

const wrongName = (pages: RouteTable) => deleteAs(pages, "Wrong");

describeWithEnv("the record delete pages", { db: true }, () => {
  testLandings(deleteAs, {
    "a delete lands where the page says, with the flash it names": [
      { deleteSuccessMessage: "Gone", deleteSuccessPath: "/admin" },
      "/admin",
      "Gone",
    ],
    "an empty delete flash and landing are kept, not defaulted": [
      { deleteSuccessMessage: "", deleteSuccessPath: "" },
      "/",
      "",
    ],
  });

  testLandings((pages) => deleteAs(pages, "Widget!"), {
    "the confirmation matches the identifier the page declares": [
      { identifier: (row) => `${row.name}!` },
      "/admin/holidays",
      "Widget deleted",
    ],
  });

  it("a refused delete shows the conflict", async () => {
    await expectFormError(await deleteAs(pagesFor({}, inUse)), "In use", 409);
  });

  it("a mismatched name with no label asks for an unnamed value", async () => {
    await expectFormError(
      await wrongName(pagesFor()),
      mismatch("").trimStart(),
    );
  });

  it("a confirmed delete lands on the list with a success flash", async () => {
    const removed: [number, unknown][] = [];
    const pages = pagesFor(
      { deleteInput: (data) => data.getString("confirmIdentifier") },
      {
        remove: (id, input) => {
          removed.push([id, input]);
          return Promise.resolve({ kind: "deleted" });
        },
      },
    );

    expectRedirectWithFlash(
      "/admin/holidays",
      "Widget deleted",
    )(await deleteAs(pages));
    expect(removed).toEqual([[7, "Widget"]]);
  });

  it("a delete with no input reader hands the command no input", async () => {
    const removed: unknown[] = [];
    const pages = pagesFor(
      {},
      {
        remove: (_id, input) => {
          removed.push(input);
          return Promise.resolve({ kind: "deleted" });
        },
      },
    );

    await deleteAs(pages);

    expect(removed).toEqual([undefined]);
  });

  it("a delete of a vanished row answers 404", async () => {
    const pages = pagesFor(
      {},
      { remove: () => Promise.resolve({ kind: "not-found" }) },
    );

    expect((await deleteAs(pages)).status).toBe(404);
  });

  it("a mismatched name uses the label the record declares", async () => {
    const pages = pagesForRecord({ nameLabel: "news.name_label" });

    await expectFormError(
      await wrongName(pages),
      mismatch(t("news.name_label")),
    );
  });

  it("a delete guard refuses the delete before it runs", async () => {
    const guarded: number[] = [];
    const pages = pagesFor({
      deleteGuard: (_row, id) => {
        guarded.push(id);
        return Promise.resolve("Still booked");
      },
    });

    await expectFormError(await deleteAs(pages), "Still booked", 409);
    expect(guarded).toEqual([7]);
  });
});
