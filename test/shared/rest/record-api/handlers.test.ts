/**
 * The five standard JSON handlers one record's API builds: the envelopes, the
 * statuses, the body schema, the mappers, the side-effect plan, and the
 * delete confirmation.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { currentAdminSurface } from "#shared/admin-surface/context.ts";
import { errorResult, okResult } from "#shared/result.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  answerOf,
  callRoute,
  type Row,
  type Verdicts,
  type WriteCalls,
  widgetRoutes,
} from "#test-utils/record-api.ts";

const newCalls = (): WriteCalls => ({ create: [], remove: [], update: [] });

/** Extra fields for every row, tagged with the hook that added them. */
const tagged = (tag: string, seen: number[][]) => ({
  extras: (rows: readonly Row[]) => {
    seen.push(rows.map((row) => row.id));
    return new Map(rows.map((row) => [row.id, { tag }]));
  },
  listPart: () => ({ reads: [], rows: () => undefined }),
  part: () => ({ reads: [], rows: () => undefined }),
});

const refused = { kind: "refused", message: "Nope" } as const;
const missing = { kind: "not-found" } as const;
const notFoundAnswer = [404, { error: "Widget not found" }];

describeWithEnv("the record API handlers", { db: true }, () => {
  it("the list answers every row through one hydration and its extras", async () => {
    const seen: number[][] = [];
    const levels: string[] = [];
    const routes = widgetRoutes({
      hydrate: tagged("hydrated", seen),
      listExtras: () => {
        levels.push(currentAdminSurface().adminLevel);
        return { total: 2 };
      },
    });

    expect(
      await answerOf(await callRoute(routes, "GET /api/admin/widgets")),
    ).toEqual([
      200,
      {
        total: 2,
        widgets: [
          { id: 1, name: "One", tag: "hydrated" },
          { id: 2, name: "Two", tag: "hydrated" },
        ],
      },
    ]);
    expect(seen).toEqual([[1, 2]]);
    expect(levels).toEqual(["owner"]);
  });

  it("a list with no hooks answers the stored rows", async () => {
    const response = await callRoute(widgetRoutes(), "GET /api/admin/widgets");

    expect(await answerOf(response)).toEqual([
      200,
      {
        widgets: [
          { id: 1, name: "One" },
          { id: 2, name: "Two" },
        ],
      },
    ]);
  });

  it("a read hydrates, strips, and projects its row", async () => {
    const seen: number[][] = [];
    const projected: [Record<string, unknown>, string][] = [];
    const routes = widgetRoutes({
      hydrate: tagged("read", seen),
      projectResponse: (row) => {
        projected.push([row, currentAdminSurface().adminLevel]);
        return { ...row, projected: true };
      },
      stripKeys: ["name"],
    });

    const response = await callRoute(
      routes,
      "GET /api/admin/widgets/:widgetId",
      undefined,
      2,
    );

    expect(await answerOf(response)).toEqual([
      200,
      { widget: { id: 2, projected: true, tag: "read" } },
    ]);
    expect(seen).toEqual([[2]]);
    expect(projected).toEqual([[{ id: 2, tag: "read" }, "owner"]]);
  });

  it("a hydration that skips a row leaves the row as stored", async () => {
    const routes = widgetRoutes({
      hydrate: {
        extras: () => new Map([[5, { tag: "other" }]]),
        listPart: () => ({ reads: [], rows: () => undefined }),
        part: () => ({ reads: [], rows: () => undefined }),
      },
    });

    const response = await callRoute(
      routes,
      "GET /api/admin/widgets/:widgetId",
      undefined,
      1,
    );

    expect(await answerOf(response)).toEqual([
      200,
      { widget: { id: 1, name: "One" } },
    ]);
  });

  it("a read of a missing row answers 404", async () => {
    const response = await callRoute(
      widgetRoutes(),
      "GET /api/admin/widgets/:widgetId",
      undefined,
      99,
    );

    expect(await answerOf(response)).toEqual(notFoundAnswer);
  });

  it("a create answers 201 with the row its hydration builds", async () => {
    const calls = newCalls();
    const sessions: (string | undefined)[] = [];
    const routes = widgetRoutes(
      {
        hydrate: tagged("hydrated", []),
        toCreateInput: (body, existing) => {
          sessions.push(`${existing}:${currentAdminSurface().adminLevel}`);
          return okResult({ name: body.name });
        },
      },
      {},
      calls,
    );

    const response = await callRoute(routes, "POST /api/admin/widgets", {
      name: "Made",
    });

    expect(await answerOf(response)).toEqual([
      201,
      { widget: { id: 9, name: "Made", tag: "hydrated" } },
    ]);
    expect(calls.create).toEqual([[{ name: "Made" }, undefined]]);
    expect(sessions).toEqual(["null:owner"]);
  });

  it("a create body the schema refuses never reaches the mapper", async () => {
    const calls = newCalls();
    const response = await callRoute(
      widgetRoutes({}, {}, calls),
      "POST /api/admin/widgets",
      { name: 7 },
    );

    expect(await answerOf(response)).toEqual([
      400,
      { error: "name must be a string" },
    ]);
    expect(calls.create).toEqual([]);
  });

  it("a mapper refusal answers 400 and writes nothing", async () => {
    const calls = newCalls();
    const routes = widgetRoutes(
      { toCreateInput: () => errorResult("Bad widget") },
      {},
      calls,
    );

    const response = await callRoute(routes, "POST /api/admin/widgets", {
      name: "Made",
    });

    expect(await answerOf(response)).toEqual([400, { error: "Bad widget" }]);
    expect(calls.create).toEqual([]);
  });

  it("an update with no schema maps the raw body against the stored row", async () => {
    const calls = newCalls();
    const existing: [Row, string | undefined][] = [];
    const routes = widgetRoutes(
      {
        toUpdateInput: (body, row) => {
          existing.push([row, currentAdminSurface().adminLevel]);
          return okResult({ name: String(body.name) });
        },
      },
      {},
      calls,
    );

    const response = await callRoute(
      routes,
      "PUT /api/admin/widgets/:widgetId",
      { name: 7 },
      2,
    );

    expect(await answerOf(response)).toEqual([
      200,
      { widget: { id: 2, name: "7" } },
    ]);
    expect(calls.update).toEqual([[2, { name: "7" }, undefined]]);
    expect(existing).toEqual([[{ id: 2, name: "Two" }, "owner"]]);
  });

  for (const [verb, key, id] of [
    ["create", "POST /api/admin/widgets", undefined],
    ["update", "PUT /api/admin/widgets/:widgetId", 1],
  ] as const) {
    it(`a refused ${verb} answers 400 and a vanished one 404`, async () => {
      const send = (verdicts: Verdicts) =>
        callRoute(widgetRoutes({}, verdicts), key, { name: "New" }, id);

      expect(await answerOf(await send({ [verb]: refused }))).toEqual([
        400,
        { error: "Nope" },
      ]);
      expect(await answerOf(await send({ [verb]: missing }))).toEqual(
        notFoundAnswer,
      );
    });
  }
});
