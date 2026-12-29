/**
 * The one write path every admin record shares: the rule runs first, the row,
 * its joins, its order append, and its activity line commit together, and a
 * refusal writes nothing.
 *
 * The HTTP contract for each record (list, read, create, update, delete, and
 * the role answers) stays with that record's own suites and the parity pins.
 */

import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import * as v from "valibot";
import { getDb } from "#db/client.ts";
import { readRows } from "#db/read.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { TransactionValidationError } from "#db/transaction-error.ts";
import {
  defineRecord,
  type RecordShapeOf,
  type RecordSpec,
  type WritePlan,
} from "#shared/rest/record.ts";
import { errorResult, okResult } from "#shared/result.ts";
import {
  getAllActivityLog,
  wasActivityLogged,
} from "#test-utils/activity-log.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import type { IdNameInput, IdNameRow } from "#test-utils/rest-fixtures.ts";

const table = tables.logistics_agents;

const widgetSpec = {
  activityName: "Widget",
  getAll: () => storedWidgets(),
  logName: (input: IdNameInput) => input.name,
  nameOf: (row: IdNameRow) => row.name,
  rule: (input: IdNameInput) =>
    input.name === "" ? errorResult("A widget needs a name") : okResult(input),
  surface: "holidays" as const,
  table,
};

const widgetRecord = (
  overrides: Partial<
    Omit<RecordSpec<RecordShapeOf<IdNameRow, IdNameInput>>, "api" | "table">
  > = {},
) =>
  defineRecord<RecordShapeOf<IdNameRow, IdNameInput>>()({
    ...widgetSpec,
    ...overrides,
  });

const storedWidgets = (): Promise<IdNameRow[]> =>
  readRows(from(table).sortedBy("id").everyColumn());

const createWidget = async (
  name: string,
  record = widgetRecord(),
): Promise<IdNameRow> => {
  const created = await record.create({ name });
  if (created.kind !== "written") throw new Error("create failed");
  return created.row;
};

describeWithEnv("the admin record write path", { db: true }, () => {
  it("create writes the row and its activity line", async () => {
    const created = await createWidget("Alpha");

    expect(created).toEqual({ id: 1, name: "Alpha" });
    expect(await wasActivityLogged("Widget 'Alpha' created")).toBe(true);
  });

  it("a record with no rule stores its input unchanged", async () => {
    const { rule: _rule, ...ruleless } = widgetSpec;
    const record =
      defineRecord<RecordShapeOf<IdNameRow, IdNameInput>>()(ruleless);

    expect(await record.create({ name: "" })).toEqual({
      kind: "written",
      row: { id: 1, name: "" },
    });
  });

  it("a refused rule writes no row and no activity line", async () => {
    const verdict = await widgetRecord().create({ name: "" });

    expect(verdict).toEqual({
      kind: "refused",
      message: "A widget needs a name",
    });
    expect(await storedWidgets()).toEqual([]);
    expect(await wasActivityLogged("Widget '' created")).toBe(false);
  });

  it("update hands the stored row to the rule and stores its answer", async () => {
    const created = await createWidget("Old");
    const record = widgetRecord({
      rule: (input, stored) =>
        okResult({
          name: stored?.name === "Old" ? `${input.name}!` : input.name,
        }),
    });

    const updated = await record.update(created.id, { name: "New" });

    expect(updated).toMatchObject({ kind: "written" });
    expect(await storedWidgets()).toEqual([{ id: 1, name: "New!" }]);
    expect(await wasActivityLogged("Widget 'New!' updated")).toBe(true);
  });

  it("an update of a missing row answers not-found", async () => {
    const verdict = await widgetRecord().update(999, { name: "Gone" });

    expect(verdict).toEqual({ kind: "not-found" });
    expect(await storedWidgets()).toEqual([]);
  });

  it("a delete refusal keeps the row and logs nothing", async () => {
    const created = await createWidget("Keep");
    const record = widgetRecord({
      deleteRefusal: () => Promise.resolve("Cannot delete this one"),
    });

    const verdict = await record.remove(created.id);

    expect(verdict).toEqual({
      kind: "refused",
      message: "Cannot delete this one",
    });
    expect(await storedWidgets()).toEqual([{ id: 1, name: "Keep" }]);
    expect(await wasActivityLogged("Widget 'Keep' deleted")).toBe(false);
  });

  it("delete removes the row and writes its activity line", async () => {
    const created = await createWidget("Bye");
    const record = widgetRecord();

    expect(await record.remove(created.id)).toEqual({ kind: "deleted" });
    expect(await storedWidgets()).toEqual([]);
    expect(await wasActivityLogged("Widget 'Bye' deleted")).toBe(true);
    expect(await record.remove(created.id)).toEqual({ kind: "not-found" });
  });

  it("a declared deleteRow owns its refusal and delete path", async () => {
    const created = await createWidget("Custom");
    const record = widgetRecord({
      deleteRow: async (row) => {
        if (row.name === "Blocked") {
          return { kind: "refused", message: "Blocked row" };
        }
        await getDb().execute(
          sql`DELETE FROM logistics_agents WHERE id = ${row.id}`,
        );
        return { kind: "deleted" };
      },
    });

    expect(await record.remove(created.id)).toEqual({ kind: "deleted" });
    expect(await storedWidgets()).toEqual([]);
    expect(await wasActivityLogged("Widget 'Custom' deleted")).toBe(false);
    expect(await record.remove(999)).toEqual({ kind: "not-found" });

    const blocked = await createWidget("Blocked");
    expect(await record.remove(blocked.id)).toEqual({
      kind: "refused",
      message: "Blocked row",
    });
    expect(await storedWidgets()).toEqual([
      { id: blocked.id, name: "Blocked" },
    ]);
  });

  it("a write with no join steps stores the row", async () => {
    const record = widgetRecord({ logAfterCommit: true });

    const created = await createWidget("Plain", record);
    expect(created).toEqual({ id: 1, name: "Plain" });

    const updated = await record.update(created.id, { name: "Plainer" });
    expect(updated).toEqual({
      kind: "written",
      row: { id: 1, name: "Plainer" },
    });
    expect(await storedWidgets()).toEqual([{ id: 1, name: "Plainer" }]);
  });

  it("a linked write names its row on every activity line", async () => {
    const record = widgetRecord({ linkActivityToRow: true });

    expect(await createWidget("Linked", record)).toEqual({
      id: 1,
      name: "Linked",
    });
    expect(
      (await getAllActivityLog()).map((entry) => [
        entry.listingId,
        entry.message,
      ]),
    ).toEqual([[1, "Widget 'Linked' created"]]);

    expect(await record.remove(1)).toEqual({ kind: "deleted" });
    expect(
      (await getAllActivityLog()).map((entry) => [
        entry.listingId,
        entry.message,
      ]),
    ).toEqual([
      [1, "Widget 'Linked' deleted"],
      [1, "Widget 'Linked' created"],
    ]);
  });

  it("a table record loads through the replica and the primary", async () => {
    const created = await createWidget("Defaults");
    const record = widgetRecord();

    expect(await record.load(created.id)).toEqual(created);
    expect(await record.loadAfterWrite(created.id)).toEqual(created);
    expect(await record.load(999)).toBeNull();
  });

  it("a table record reads a page from the replica and a write from the primary", async () => {
    const record = widgetRecord();
    await createWidget("Spied", record);
    const reads: string[] = [];
    const db = getDb();
    const realExecute = db.execute.bind(db);
    const realBatch = db.batch.bind(db);
    using _execute = stub(db, "execute", (...args) => {
      reads.push("replica");
      return realExecute(...(args as Parameters<typeof realExecute>));
    });
    using _batch = stub(db, "batch", (...args) => {
      reads.push(args[1] === "write" ? "primary" : "replica");
      return realBatch(...(args as Parameters<typeof realBatch>));
    });

    await record.load(1);
    await record.loadAfterWrite(1);
    reads.push("update");
    await record.update(1, { name: "Moved" });

    expect(reads.slice(0, 3)).toEqual(["replica", "primary", "update"]);
    expect(reads.at(-1)).toBe("primary");
  });

  it("a join write sees the written id and the ruled input", async () => {
    const joined: [number, string, unknown][] = [];
    const record = widgetRecord({
      afterWrite: (_tx, id, input, state) => {
        joined.push([id, input.name, state]);
        return Promise.resolve();
      },
      rule: (input) => okResult({ name: `${input.name}!` }),
    });

    await createWidget("Joined", record);

    expect(joined).toEqual([[1, "Joined!", null]]);
  });

  it("a write logged after commit names its row only when linked", async () => {
    const logLines = async () =>
      (await getAllActivityLog()).map((entry) => [
        entry.listingId,
        entry.message,
      ]);
    const linked = widgetRecord({
      linkActivityToRow: true,
      logAfterCommit: true,
    });
    await createWidget("Late", linked);
    await linked.update(1, { name: "Later" });
    await createWidget("Loose", widgetRecord({ logAfterCommit: true }));

    expect(await logLines()).toEqual([
      [null, "Widget 'Loose' created"],
      [1, "Widget 'Later' updated"],
      [1, "Widget 'Late' created"],
    ]);
  });

  it("a refused write logged after commit logs nothing", async () => {
    const record = widgetRecord({
      logAfterCommit: true,
      order: {
        append: () => {
          throw new TransactionValidationError("Order failed");
        },
      },
    });

    expect(await record.create({ name: "Unlogged" })).toEqual({
      kind: "refused",
      message: "Order failed",
    });
    expect(await getAllActivityLog()).toEqual([]);
  });

  const refusedPlans: [
    string,
    WritePlan<undefined, unknown, IdNameInput, IdNameRow>,
    string,
  ][] = [
    [
      "a plan refusal writes nothing",
      { prepare: () => Promise.resolve(errorResult("No side data")) },
      "No side data",
    ],
    [
      "a failed join write rolls the row and the log back",
      {
        persist: () => {
          throw new TransactionValidationError("Join failed");
        },
      },
      "Join failed",
    ],
  ];
  for (const [title, plan, message] of refusedPlans) {
    it(title, async () => {
      const verdict = await widgetRecord().create({ name: "Planned" }, plan);

      expect(verdict).toEqual({ kind: "refused", message });
      expect(await storedWidgets()).toEqual([]);
      expect(await getAllActivityLog()).toEqual([]);
    });
  }

  it("a failed order append rolls the row back", async () => {
    const record = widgetRecord({
      order: {
        append: () => {
          throw new TransactionValidationError("Order failed");
        },
      },
    });

    const verdict = await record.create({ name: "Unordered" });

    expect(verdict).toEqual({ kind: "refused", message: "Order failed" });
    expect(await storedWidgets()).toEqual([]);
  });

  it("only a create appends the row to its order, so an update keeps its place", async () => {
    const appended: unknown[] = [];
    const record = widgetRecord({
      order: {
        append: ({ key }) => {
          appended.push(key);
          return Promise.resolve();
        },
      },
    });
    await createWidget("First", record);
    await createWidget("Second", record);

    expect(await record.update(1, { name: "Renamed" })).toEqual({
      kind: "written",
      row: { id: 1, name: "Renamed" },
    });
    expect(appended).toEqual([1, 2]);
  });

  it("reads all rows through its table when no custom collection read is given", async () => {
    const { getAll: _getAll, ...listless } = widgetSpec;
    const record =
      defineRecord<RecordShapeOf<IdNameRow, IdNameInput>>()(listless);
    await createWidget("Alpha", record);

    expect(await record.getAll()).toEqual([{ id: 1, name: "Alpha" }]);
  });
});

describe("the record read defaults", () => {
  type Widget = RecordShapeOf<IdNameRow, IdNameInput>;
  const bareRecord = (
    spec: Partial<Omit<RecordSpec<Widget>, "api" | "table">> = {},
  ) =>
    defineRecord<Widget>()({
      activityName: "Widget",
      logName: (input) => input.name,
      nameOf: (row) => row.name,
      rule: (input) => okResult(input),
      surface: "holidays",
      ...spec,
    });

  it("a record with no declared read refuses the read it cannot serve", () => {
    const r = bareRecord();
    expect(() => r.getAll()).toThrow("declares no collection read");
    expect(() => r.load(1)).toThrow("declares no load read");
  });

  it("the activity name is the API label unless the record states one", () => {
    const api = {
      label: "Holiday",
      path: "holidays",
      singleSchema: v.unknown(),
    };
    const unnamed = (spec: Partial<Omit<RecordSpec<Widget>, "table">> = {}) =>
      defineRecord<Widget>()({
        logName: (input) => input.name,
        nameOf: (row) => row.name,
        surface: "holidays",
        ...spec,
      });
    expect(unnamed({ api }).activityName).toBe("Holiday");
    expect(unnamed({ activityName: "Day off", api }).activityName).toBe(
      "Day off",
    );
    expect(() => unnamed()).toThrow("declares no activity name");
  });

  it("a domain write that declares no update refuses an update", () => {
    const record = bareRecord({
      write: {
        create: () => Promise.resolve({ kind: "refused", message: "No" }),
        remove: () => Promise.resolve({ kind: "not-found" }),
      },
    });
    expect(() => record.update(1, { name: "Edited" })).toThrow(
      "declares no update",
    );
  });

  it("allPart and onePart serve reads and primary write read-back", async () => {
    const row: IdNameRow = { id: 3, name: "Bundled" };
    const record = bareRecord({
      allPart: () => ({ reads: [], rows: () => [row] }),
      onePart: (id) => ({ reads: [], rows: () => (id === 3 ? row : null) }),
    });
    expect(await record.getAll()).toEqual([row]);
    expect(await record.load(3)).toEqual(row);
    expect(await record.loadAfterWrite(3)).toEqual(row);
    const customRow = { id: 9, name: "Custom" };
    const custom = widgetRecord({
      onePart: (id) => ({
        reads: [],
        rows: () => Promise.resolve(id === 9 ? customRow : null),
      }),
    });
    expect(await custom.loadAfterWrite(9)).toEqual(customRow);
  });

  const tablelessReads: [string, Partial<RecordSpec<Widget>>][] = [
    [
      "a record with no table refuses every generated write",
      {
        getAll: () => Promise.resolve([]),
        load: (id) =>
          Promise.resolve(id === 1 ? { id: 1, name: "Loaded" } : null),
      },
    ],
    [
      "a record with no table finds a write's row through its read-back",
      {
        load: () => Promise.resolve(null),
        loadAfterWrite: (id) =>
          Promise.resolve(id === 1 ? { id: 1, name: "Committed" } : null),
      },
    ],
  ];
  for (const [title, reads] of tablelessReads) {
    it(title, async () => {
      const record = bareRecord(reads);
      expect(() => record.create({ name: "Orphan" })).toThrow(
        "The record for holidays declares no table",
      );
      await expect(record.update(1, { name: "Orphan" })).rejects.toThrow(
        "The record for holidays declares no table",
      );
      expect(await record.remove(2)).toEqual({ kind: "not-found" });
    });
  }

  it("refuses a write whose text is past the cap of its field", async () => {
    const record = bareRecord({
      fields: [
        { key: "name", kind: "text", label: "common.name", maxLength: 3 },
      ],
    });
    const refusal = {
      kind: "refused",
      message: "Name must be 3 characters or fewer",
    };
    expect(await record.create({ name: "Long" })).toEqual(refusal);
    expect(await record.update(1, { name: "Long" })).toEqual(refusal);
  });
});
