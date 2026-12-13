/**
 * The stylesheet rules that keep a control readable: the text of a
 * button-styled link, and the width of a box that takes a measurement.
 */

import { join } from "node:path";
import { describe, it } from "@std/testing/bdd";
import { projectRoot } from "#scripts/project-root.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const partial = (fileName: string): Promise<string> =>
  Deno.readTextFile(join(projectRoot, "src/ui/static", fileName));

describe("control styles", () => {
  it("keeps the link colour off the text of a button-styled link", async () => {
    // `a.small` is more specific than `.btn`. The link colour is the
    // background of a button, so the text of `a.btn.small` became invisible.
    const typography = await partial("_typography.scss");
    expectIncludesAll(typography, [
      "a.muted:not(.btn),\na.small:not(.btn) {\n  color: var(--color-link);\n}",
      ".btn {\n  background-color: var(--color-link);\n  border: 2px solid var(--color-link);\n  color: var(--color-bg);",
    ]);
  });

  it("gives each weight, length and volume box room for ten digits", async () => {
    expectIncludesAll(await partial("_editor.scss"), [
      'input[type="number"]:is([name$="eightG"], [name$="Mm"], [name$="Cm3"]) {\n  width: 16ch;\n}',
    ]);
    expectIncludesAll(await partial("_admin-tables.scss"), [
      '.stock-filter-field input[type="number"] {\n  max-width: 100%;\n  width: 16ch;\n}',
    ]);
  });

  it("keeps the stock search wide and fits each list to its choices", async () => {
    expectIncludesAll(await partial("_admin-tables.scss"), [
      '.stock-filter-field input[type="search"] {\n  max-width: 100%;\n  width: 28rem;\n}',
      ".stock-filter-field select {\n    field-sizing: content;\n    width: auto;",
    ]);
  });
});
