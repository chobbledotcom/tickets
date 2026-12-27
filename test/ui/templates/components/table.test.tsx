import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { t } from "#i18n";
import { defineKeyedTable, defineTable } from "#shared/tables/definition.ts";
import {
  renderColumnReference,
  renderStackedTable,
  renderTable,
  tableColumnText,
} from "#templates/components/table.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";

describe("typed table rendering", () => {
  it("ignores non-text and empty cell classes through the renderer", () => {
    const table = defineTable<{
      className: boolean | number | string | undefined;
      value: string;
    }>([
      {
        cell: (row) => row.value,
        cellAttrs: (row) => ({ class: row.className }),
        header: "Value",
      },
    ]);
    const html = String(
      renderTable(
        table,
        ["", 4, true, false, undefined].map((className, index) => ({
          className,
          value: `Value ${index}`,
        })),
      ),
    );

    assertStringIncludes(
      html,
      "<tbody><tr><td>Value 0</td></tr><tr><td>Value 1</td></tr><tr><td>Value 2</td></tr><tr><td>Value 3</td></tr><tr><td>Value 4</td></tr></tbody>",
    );
  });

  it("uses the label as the default column header", () => {
    const listingColumnText = tableColumnText("listings_table.column");
    const defaults = listingColumnText("description");
    expect(defaults.label()).toBe(t("listings_table.column.description.label"));
    expect(defaults.description()).toBe(
      t("listings_table.column.description.description"),
    );
    expect(defaults.header()).toBe(
      t("listings_table.column.description.label"),
    );
    expect(listingColumnText("name", "header").header()).toBe(
      t("listings_table.column.name.header"),
    );
  });

  it("renders row values, attributes, classes, and an empty state", () => {
    const table = defineTable<{ amount: number }>([
      {
        cell: (row) => row.amount,
        cellAttrs: () => ({ class: "highlight", title: "Exact amount" }),
        class: "amount",
        header: "Amount",
      },
    ]);

    assertStringIncludes(
      String(renderTable(table, [{ amount: 12 }])),
      '<td class="col-amount highlight" title="Exact amount">12</td>',
    );
    assertStringIncludes(
      String(renderStackedTable(table, [{ amount: 12 }])),
      '<td class="col-amount highlight" title="Exact amount" data-label="Amount">12</td>',
    );
    assertStringIncludes(
      String(renderTable(table, [], { empty: "None" })),
      '<td colspan="1">None</td>',
    );
  });

  it("applies universal column alignment and header tooltips", () => {
    const table = defineTable<{ count: number; total: number }>([
      {
        align: "center",
        cell: (row) => row.count,
        header: "Out",
        headerTitle: "Checked out",
      },
      {
        align: "right",
        cell: (row) => row.total,
        header: "Req",
        headerTitle: () => "Quantity needed",
      },
    ]);
    const html = String(renderTable(table, [{ count: 2, total: 5 }]));
    expectIncludesAll(html, [
      '<th class="col-align-center" title="Checked out">Out</th>',
      '<th class="col-align-right" title="Quantity needed">Req</th>',
      '<td class="col-align-center">2</td>',
      '<td class="col-align-right">5</td>',
    ]);
  });

  it("hides default-order columns named in hiddenKeys", () => {
    const table = defineKeyedTable<{ hidden: string; shown: string }>([
      { cell: (row) => row.shown, header: "Shown", key: "shown" },
      { cell: (row) => row.hidden, header: "Hidden", key: "hidden" },
    ]);

    const html = String(
      renderTable(table, [{ hidden: "Remove", shown: "Keep" }], {
        hiddenKeys: new Set<"shown" | "hidden">(["hidden"]),
      }),
    );
    expectIncludesAll(html, [
      "<thead><tr><th>Shown</th></tr></thead>",
      "<tbody><tr><td>Keep</td></tr></tbody>",
    ]);
  });

  it("renders attributes derived from each row", () => {
    const table = defineTable<{ active: boolean; name: string }>([
      { cell: (row) => row.name, header: "Name" },
    ]);

    assertStringIncludes(
      String(
        renderTable(table, [{ active: false, name: "Hidden" }], {
          rowAttrs: (row) =>
            row.active ? {} : { class: "inactive-row", "data-active": "false" },
        }),
      ),
      '<tr class="inactive-row" data-active="false"><td>Hidden</td></tr>',
    );
  });

  it("renders semantic row headers", () => {
    const table = defineTable<{ label: string; value: string }>([
      {
        cell: (row) => row.label,
        header: "Field",
        rowHeader: true,
      },
      { cell: (row) => row.value, header: "Value" },
    ]);

    assertStringIncludes(
      String(renderTable(table, [{ label: "Name", value: "Alice" }])),
      '<th scope="row">Name</th><td>Alice</td>',
    );
  });

  it("renders only documented columns in the reference", () => {
    const table = defineKeyedTable<{ name: string }>([
      {
        cell: (row) => row.name,
        description: "Stored name",
        header: "Name",
        key: "name",
        label: "Name",
      },
      { cell: () => "hidden", header: "Internal", key: "internal" },
    ]);

    const html = String(renderColumnReference(table));
    expectIncludesAll(html, [
      `<th>${t("guide.table_reference.tag")}</th>`,
      `<th>${t("guide.table_reference.label")}</th>`,
      `<th>${t("guide.table_reference.description")}</th>`,
      "{{name}}",
      "Stored name",
    ]);
    assert(!html.includes("{{internal}}"));
  });
});
