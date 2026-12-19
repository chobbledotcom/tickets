import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { parseCommand } from "#cli/commands.ts";
import { describeEntries } from "#cli/describe.ts";
import { runApi } from "#cli/run.ts";
import { placeHold } from "#test/blackbox/stock/holds.ts";
import { addBulkItem, PATH, stockRoom } from "#test/blackbox/stock/items.ts";
import {
  fieldsBody,
  parseOrUsage,
  recordingTransport,
  runDeps,
  testTable,
} from "#test-utils/cli-table.ts";
import { describeWithEnv } from "#test-utils/db.ts";

/** Assert that a command is a usage error (exit 2) whose message names the
 *  fragment. */
const expectUsage = (args: string[], fragment: string): void => {
  const answer = parseOrUsage(args);
  expect(answer.code).toBe(2);
  assertStringIncludes(answer.message, fragment);
};

describe("CLI custom route filters", () => {
  it("parses the filtered external source reads with their query", () => {
    const cases: [string[], object][] = [
      [
        ["linkLookup", "external-sources", "external_id=ABC 1"],
        { id: undefined, query: { external_id: "ABC 1" } },
      ],
      [
        ["linkSearch", "external-sources", "link_type=listing", "link_id=4"],
        { id: undefined, query: { link_id: "4", link_type: "listing" } },
      ],
      [
        ["links", "external-sources", "3", "external_id=a=b"],
        { id: 3, query: { external_id: "a=b" } },
      ],
    ];
    for (const [args, expected] of cases) {
      const parsed: unknown = parseCommand(testTable, args);
      expect(parsed).toMatchObject({ kind: "custom", ...expected });
    }
  });

  it("answers exit 2 for a filter route call the route cannot take", () => {
    expectUsage(["linkLookup", "external-sources", "3"], "takes no id");
    expectUsage(["links", "external-sources", "a=b"], "needs the source id");
    expectUsage(
      ["linkLookup", "external-sources", "external_id=a", "external_id=b"],
      "'external_id' appears twice",
    );
  });

  it("keeps GET routes with empty field schemas free of a body", async () => {
    const { requests, transport } = recordingTransport({ notes: [] });
    const args = ["notes", "stock-items", "7", "q=a=b"];
    const result = await runApi(args, runDeps(testTable, transport));
    expect(result.code).toBe(0);
    expect(requests).toEqual([
      { method: "GET", path: "/api/admin/stock-items/7/notes?q=a%3Db" },
    ]);
    expectUsage([...args, "{}"], "Too many arguments");
  });
});

describe("CLI custom writes", () => {
  it("describes the release fields but no body for a read", () => {
    const { resources } = describeEntries(Object.entries(testTable));
    expect(resources["stock-holds"]?.customRoutes.release).toEqual({
      ...fieldsBody(
        ["revision", "number", true],
        ["stock_item_id", "number", true],
      ),
      method: "POST",
      subpath: ":holdId/release",
    });
    expect(resources["stock-items"]?.customRoutes.notes).toEqual({
      method: "GET",
      subpath: ":itemId/notes",
    });
  });

  it("keeps the last JSON argument separate from ids and query parameters", async () => {
    const note = { note: "size=L" };
    const settings = { reserved_ready_for_kit: false };
    for (const { args, body, method, path, reply } of [
      {
        args: ["saveNote", "stock-items", "7", "q=x=y"],
        body: note,
        method: "POST",
        path: "/api/admin/stock-items/7/notes?q=x%3Dy",
        reply: { note: { id: 3, ...note } },
      },
      {
        args: ["updateSettings", "warehouse"],
        body: settings,
        method: "PUT",
        path: "/api/admin/warehouse/settings",
        reply: { warehouse_settings: settings },
      },
    ]) {
      const { requests, transport } = recordingTransport(reply);
      const result = await runApi(
        [...args, JSON.stringify(body)],
        runDeps(testTable, transport),
      );
      expect(result.code).toBe(0);
      expect(requests).toEqual([{ body, method, path }]);
    }
  });
});

describeWithEnv("CLI stock holds", { db: true }, () => {
  it("releases a hold through the admin API with the body from stdin", async () => {
    const room = await stockRoom();
    const { api } = room;
    const item = await addBulkItem(room);
    const hold = await placeHold(api, item);
    const result = await runApi(
      ["release", "stock-holds", String(hold.id), "-"],
      runDeps(testTable, api.transport, {
        readStdin: async () =>
          JSON.stringify({ revision: hold.revision, stock_item_id: item.id }),
      }),
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out ?? "")).toEqual({
      hold: { ...hold, outcome: "released", revision: hold.revision + 1 },
    });
    expect((await api.get(`${PATH}/${item.id}/holds`)).body).toEqual({
      holds: [],
    });
  });
});
