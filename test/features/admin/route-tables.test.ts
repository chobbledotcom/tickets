import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  declaredPathOrNull,
  defineAdminRoutes,
  destinationRoutes,
  entityTabRoutes,
  pageRoutes,
  recordRoutes,
} from "#routes/admin/route-tables.ts";

const request = new Request("http://localhost/admin/things/7");

/** A fake page that records what renderTab was called with. */
const recordingPage = () => {
  const calls: [number, string][] = [];
  return {
    calls,
    renderTab: (_request: Request, id: number, tab: string) => {
      calls.push([id, tab]);
      return Promise.resolve(new Response("ok"));
    },
  };
};

describe("entityTabRoutes", () => {
  test("binds the detail and tab routes under the declared path", async () => {
    const page = recordingPage();
    const routes = entityTabRoutes("/admin/things/:id", page);
    expect(Object.keys(routes).toSorted()).toEqual([
      "GET /admin/things/:id",
      "GET /admin/things/:id/:tab",
    ]);
    await routes["GET /admin/things/:id"](request, { id: 7 });
    await routes["GET /admin/things/:id/:tab"](request, {
      id: 7,
      tab: "edit",
    });
    expect(page.calls).toEqual([
      [7, ""],
      [7, "edit"],
    ]);
  });

  test("reads the record from whichever parameter the path names", async () => {
    const page = recordingPage();
    const routes = entityTabRoutes("/admin/things/:thingId", page);
    expect(Object.keys(routes).toSorted()).toEqual([
      "GET /admin/things/:thingId",
      "GET /admin/things/:thingId/:tab",
    ]);
    await routes["GET /admin/things/:thingId"](request, { thingId: 3 });
    await routes["GET /admin/things/:thingId/:tab"](request, {
      tab: "activity",
      thingId: 3,
    });
    expect(page.calls).toEqual([
      [3, ""],
      [3, "activity"],
    ]);
  });

  test("finds the record parameter however short the path before it", () => {
    // The helper makes no assumption about what precedes the parameter, so a
    // one-character base binds exactly like an /admin/... one.
    const page = recordingPage();
    const routes = entityTabRoutes("x/:thingId", page);

    expect(Object.keys(routes).toSorted()).toEqual([
      "GET x/:thingId",
      "GET x/:thingId/:tab",
    ]);
  });

  test("refuses a path that names no record", () => {
    // Binding a list path here would serve the whole collection's URL to a
    // handler that wants one record's id, and read undefined for it.
    expect(() => entityTabRoutes("/admin/things", recordingPage())).toThrow(
      "Entity detail path names no record: /admin/things",
    );
  });

  test("refuses a path whose parameter is not its last part", () => {
    expect(() =>
      entityTabRoutes("/admin/things/:id/edit", recordingPage()),
    ).toThrow("Entity detail path names no record: /admin/things/:id/edit");
  });

  test("refuses a path whose last part only looks like the parameter", () => {
    // The tail after the last `:` crosses a slash here, so `subId` is a fixed
    // part of the path and not the parameter the page would be handed.
    expect(() =>
      entityTabRoutes("/admin/things/:id/subId", recordingPage()),
    ).toThrow("Entity detail path names no record: /admin/things/:id/subId");
  });

  test("refuses a parameter the router does not read as a number", () => {
    // The page is handed the record as a number, and the router only converts
    // a parameter called `id` or ending in `Id`. A `:slug` would arrive as a
    // string wearing a number's type.
    expect(() =>
      entityTabRoutes("/admin/things/:slug", recordingPage()),
    ).toThrow("Entity detail path names no record: /admin/things/:slug");
  });
});

describe("pageRoutes", () => {
  const answer = (body: string) => () => Promise.resolve(new Response(body));
  /** A record route that answers the id it was handed. */
  const idAnswer = (_request: Request, { id }: { id: number }) =>
    Promise.resolve(new Response(String(id)));
  const handlers = {
    createPost: answer("create"),
    deleteGet: idAnswer,
    deletePost: idAnswer,
    editPost: idAnswer,
    listGet: answer("list"),
    newGet: answer("new"),
  };
  const paths = {
    deletePath: "/admin/things/:thingId/delete",
    editPath: "/admin/things/:id/edit",
    listPath: "/admin/things",
    newPath: "/admin/things/new",
  };

  test("binds each handler under the path its pages resolved", async () => {
    const routes = pageRoutes(paths, handlers);
    const keys = [
      "GET /admin/things",
      "GET /admin/things/:thingId/delete",
      "GET /admin/things/new",
      "POST /admin/things",
      "POST /admin/things/:id/edit",
      "POST /admin/things/:thingId/delete",
    ];
    expect(Object.keys(routes).toSorted()).toEqual(keys);
    const bodies = await Promise.all(
      keys.map(async (key) =>
        (await routes[key]!(request, { id: 4, thingId: 3 })).text(),
      ),
    );
    expect(bodies).toEqual(["list", "3", "new", "create", "4", "3"]);
  });

  test("leaves out a route with no path or no handler", () => {
    const routes = pageRoutes(
      { ...paths, editPath: null, newPath: null },
      { ...handlers, createPost: null, listGet: null },
    );
    expect(Object.keys(routes).toSorted()).toEqual([
      "GET /admin/things/:thingId/delete",
      "POST /admin/things/:thingId/delete",
    ]);
  });

  test("leaves out a record route with no handler", () => {
    const routes = pageRoutes(paths, { ...handlers, editPost: null });
    expect(Object.keys(routes)).not.toContain("POST /admin/things/:id/edit");
    expect(Object.keys(routes)).toHaveLength(5);
  });

  test("refuses a record path whose parameter is not a number", () => {
    expect(() =>
      pageRoutes(
        { ...paths, deletePath: "/admin/things/:slug/delete" },
        handlers,
      ),
    ).toThrow("Entity detail path names no record: /admin/things/:slug");
  });
});

describe("declaredPathOrNull", () => {
  test("keeps only a path the surface declares", () => {
    const paths = ["/admin/settings", "/admin/settings/never-declared"];
    expect(paths.map(declaredPathOrNull)).toEqual(["/admin/settings", null]);
  });
});

describe("defineAdminRoutes", () => {
  test("passes a route whose path a declared destination serves", () => {
    const handler = () => Promise.resolve(new Response("ok"));
    const routes = defineAdminRoutes({
      "GET /admin/settings": handler,
    });
    expect(routes["GET /admin/settings"]).toBe(handler);
  });

  test("refuses a route whose path no destination declares", () => {
    expect(() =>
      defineAdminRoutes({
        "POST /admin/settings/never-declared": () =>
          Promise.resolve(new Response("ok")),
      }),
    ).toThrow(
      'No admin route is declared for "POST /admin/settings/never-declared"',
    );
  });
});

describe("recordRoutes", () => {
  test("binds the page routes and the record page's two tabs", async () => {
    const page = recordingPage();
    const list = () => Promise.resolve(new Response("list"));
    const routes = recordRoutes(
      { surface: "holidays" },
      { "GET /admin/holidays": list },
      page,
    );
    expect(Object.keys(routes).toSorted()).toEqual([
      "GET /admin/holidays",
      "GET /admin/holidays/:id",
      "GET /admin/holidays/:id/:tab",
    ]);
    expect(routes["GET /admin/holidays"]).toBe(list);
    await routes["GET /admin/holidays/:id/:tab"](request, {
      id: 5,
      tab: "edit",
    });
    expect(page.calls).toEqual([[5, "edit"]]);
  });
});

describe("destinationRoutes", () => {
  test("binds each method under the path its route declares", async () => {
    const answer = (body: string) => () => Promise.resolve(new Response(body));
    const routes = destinationRoutes({
      attendeeDelete: {
        delete: answer("delete"),
        get: answer("get"),
        post: answer("post"),
      },
      attendees: { get: answer("list") },
    });
    expect(Object.keys(routes).toSorted()).toEqual([
      "DELETE /admin/attendees/:attendeeId/delete",
      "GET /admin/attendees",
      "GET /admin/attendees/:attendeeId/delete",
      "POST /admin/attendees/:attendeeId/delete",
    ]);
    const bodies = await Promise.all(
      [
        "DELETE /admin/attendees/:attendeeId/delete",
        "GET /admin/attendees",
        "GET /admin/attendees/:attendeeId/delete",
        "POST /admin/attendees/:attendeeId/delete",
      ].map(async (key) => (await routes[key]!(request, {})).text()),
    );
    expect(bodies).toEqual(["delete", "list", "get", "post"]);
  });

  test("binds only the methods a route names", () => {
    const post = () => Promise.resolve(new Response("post"));
    expect(Object.keys(destinationRoutes({ attendees: { post } }))).toEqual([
      "POST /admin/attendees",
    ]);
  });

  test("binds nothing for an empty table", () => {
    expect(destinationRoutes({})).toEqual({});
  });
});
