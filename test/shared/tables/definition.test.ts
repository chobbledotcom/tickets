import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import * as v from "valibot";
import type { KeyedTableColumn, TableColumn } from "#shared/tables/column.ts";
import {
  attachTableRenderers,
  columnOrThrow,
  defineKeyedTable,
  defineTable,
} from "#shared/tables/definition.ts";
import { defineTableLayout } from "#shared/tables/layout.ts";

type Row = { name: string; status: string };

const columns: TableColumn<Row>[] = [
  { cell: (row) => row.name, header: "Name" },
  { cell: (row) => row.status, header: "Status" },
];

const keyedColumns: KeyedTableColumn<Row, undefined, "name" | "status">[] = [
  { cell: (row) => row.name, header: "Name", key: "name" },
  { cell: (row) => row.status, header: "Status", key: "status" },
];

describe("defineTable", () => {
  test("keeps fixed tables to their declared columns", () => {
    const table = defineTable(columns);

    expect(table.columns).toBe(columns);
    expect("layout" in table).toBe(false);
  });

  test("attaches every renderer to a configurable layout", () => {
    const layout = defineTableLayout(v.picklist(["name", "status"]), ["name"]);
    const table = attachTableRenderers<Row, undefined, "name" | "status">(
      layout,
      {
        name: { cell: (row) => row.name, header: "Name" },
        status: { cell: (row) => row.status, header: "Status" },
      },
    );

    expect(table.columns.map((column) => column.key)).toEqual([
      "name",
      "status",
    ]);
    expect(table.layout.defaultColumnKeys).toEqual(["name"]);
    expect(table.layout.parse("{{status}}").columnKeys).toEqual(["status"]);
    expect(table.layout.validate("{{status}}")).toBe(null);
    assertStringIncludes(
      table.layout.validate("{{missing}}") ?? "",
      'Unknown column "missing"',
    );
  });

  test("rejects an empty column list", () => {
    expect(() => defineTable<Row>([])).toThrow(
      "defineTable: columns cannot be empty",
    );
  });

  test("rejects a configurable layout that holds no column", () => {
    const layout = defineTableLayout(v.picklist([]), []);

    expect(() =>
      attachTableRenderers<Row, undefined, never>(layout, {}),
    ).toThrow("defineTable: columns cannot be empty");
  });

  test("rejects duplicate keyed-table keys", () => {
    expect(() =>
      defineKeyedTable<Row>([
        { cell: (row) => row.name, header: "First", key: "name" },
        { cell: (row) => row.name, header: "Second", key: "name" },
      ]),
    ).toThrow("defineTable: column keys must be unique");
  });

  test("rejects a layout renderer that is missing", () => {
    const layout = defineTableLayout(v.picklist(["name", "status"]), [
      "name",
      "status",
    ]);
    const renderers = {
      name: { cell: (row: Row) => row.name, header: "Name" },
      status: { cell: (row: Row) => row.status, header: "Status" },
    };
    Reflect.deleteProperty(renderers, "status");

    expect(() => attachTableRenderers(layout, renderers)).toThrow(
      'attachTableRenderers: key "status" has no renderer',
    );
  });

  test("rejects an inherited renderer name that is not owned", () => {
    const layout = defineTableLayout(v.picklist(["toString"]), ["toString"]);
    const renderers = {
      toString: { cell: (row: Row) => row.name, header: "Name" },
    };
    Reflect.deleteProperty(renderers, "toString");

    expect(() => attachTableRenderers(layout, renderers)).toThrow(
      'attachTableRenderers: key "toString" has no renderer',
    );
  });

  test("rejects a renderer outside the layout", () => {
    const layout = defineTableLayout(v.picklist(["name"]), ["name"]);
    const renderers = Object.assign(
      { name: { cell: (row: Row) => row.name, header: "Name" } },
      { status: { cell: (row: Row) => row.status, header: "Status" } },
    );

    expect(() => attachTableRenderers(layout, renderers)).toThrow(
      'attachTableRenderers: renderer key "status" is not in the layout',
    );
  });
});

describe("columnOrThrow", () => {
  test("returns the declared column", () => {
    expect(columnOrThrow(defineKeyedTable(keyedColumns), "status")).toBe(
      keyedColumns[1],
    );
  });

  test("rejects an unknown column", () => {
    expect(() =>
      columnOrThrow(
        defineKeyedTable(keyedColumns),
        "missing" as "name" | "status",
      ),
    ).toThrow(
      'Column "missing" is not in the table\'s set (have name, status)',
    );
  });
});
