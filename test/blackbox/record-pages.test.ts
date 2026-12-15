import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { createApi } from "#test/blackbox/api.ts";
import { labelsOfKind } from "#test/blackbox/contracts/record-labels-faces.ts";
import { createApp } from "#test/blackbox/driver.ts";
import {
  activityLogEntries,
  checkboxValues,
  errorOn,
  expectAbsentAll,
  expectBoxes,
  expectChildNotFound,
  expectFlashRefusals,
  expectRefusedApiWrites,
  expectRefusedForm,
  fieldsetsOf,
  listRows,
  selectChoices,
  selectedValue,
} from "#test/blackbox/record-pages.ts";
import { idOf } from "#test/blackbox/redirects/support.ts";
import { idFromRedirect } from "#test/blackbox/settings.ts";

describe("the records a page shows", () => {
  it("reads record labels after the menu and stops at the first editor template", () => {
    const list = "<nav><h1>Menu</h1></nav><h1>Bookings</h1>";
    expect(labelsOfKind(list, "h1")).toBe("Bookings");
    expect(
      labelsOfKind(`${list}<template></template><h1>Editor</h1>`, "h1"),
    ).toBe("Bookings");
  });

  it("takes the redirect ID from its own delete link, not one in a nested row", async () => {
    const html = `<table><tr><td>/from</td><td><a href="/to">Destination</a>
      <table><tr><td><a href="/admin/redirects/12/delete">Delete nested</a></td></tr></table>
      <a href="/admin/redirects/23/delete">Delete this redirect</a></td></tr></table>`;
    const app = createApp(() => Promise.resolve(new Response(html)));
    expect(await idOf(app, "/from")).toBe(23);
  });

  it("keeps the boxes of nested and adjacent fieldsets with their own legends", () => {
    expect(
      fieldsetsOf(`<form>
      <fieldset><legend>Kit &amp; tools</legend>
        <input name="kit">
        <fieldset><legend>Member</legend><textarea name="note"></textarea></fieldset>
        <select name="size"></select>
      </fieldset>
      <fieldset><legend>Payment</legend><input name="amount"></fieldset>
      <fieldset><input name="unlabelled"></fieldset>
    </form>`),
    ).toEqual([
      ["Kit & tools", ["kit", "size"]],
      ["Member", ["note"]],
      ["Payment", ["amount"]],
    ]);
  });

  it("reads the first error message, not an error code stored in the record", async () => {
    const reports = await Promise.all(
      ["", '<div class="error">Name required</div>'].map(async (message) => {
        const html = `<div class="error-code">E06</div>${message}`;
        const app = createApp(() => Promise.resolve(new Response(html)));
        return errorOn(await app.get("/items"));
      }),
    );
    expect(reports).toEqual([undefined, "Name required"]);
  });

  it("reads each record's own cells, including inline parts of one value", async () => {
    const html = `<table>
      <tr><th>Item</th><th>Volume</th></tr>
      <tr class="record"><td><a href="/kit">Kit &amp;amp; bed</a></td><td>2 m<sup>3</sup></td></tr>
      <tr><td>Tent<table><tr><td>Pegs</td><td>1 L</td></tr></table></td><td>3 m<sup>3</sup></td></tr>
    </table>`;
    const app = createApp(() => Promise.resolve(new Response(html)));
    expect(await listRows(app, "/items")).toEqual([
      ["Kit &amp; bed", "2 m3"],
      ["Tent", "3 m3"],
      ["Pegs", "1 L"],
    ]);
  });

  it("checks refused form submissions with preserved values and optional extra text", async () => {
    const app = createApp((request) =>
      Promise.resolve(
        request.method === "GET"
          ? new Response(
              '<form method="POST" action="/items"><input name="name"><input name="code"></form>',
            )
          : new Response(
              '<div class="error">Name is required</div><p>Existing row</p><input name="name" value=""><input name="code" value="A1">',
              { status: 400 },
            ),
      ),
    );
    await expectRefusedForm(
      app,
      "/items",
      { code: "A1", name: "" },
      "Name is required",
    );
    await expectRefusedForm(
      app,
      "/items/new",
      { code: "A1" },
      "Name is required",
      { action: "/items", alsoContains: "Existing row" },
    );
  });

  it("checks refused API writes for both POST and PUT, with and without an unchanged GET check", async () => {
    const api = createApi(
      (request) =>
        Promise.resolve(
          request.method === "GET"
            ? new Response('{"item":{"id":1,"name":"Kept"}}', { status: 200 })
            : new Response(`{"error":"Bad ${request.method}"}`, {
                status: 400,
              }),
        ),
      "k1",
    );
    await expectRefusedApiWrites(api, "POST", "/items", [
      [{ name: "" }, "Bad POST"],
    ]);
    await expectRefusedApiWrites(
      api,
      "PUT",
      "/items/1",
      [[{ name: "" }, "Bad PUT"]],
      "/items/1",
    );
  });

  it("extracts redirect IDs, checks PRG flash refusals, DOM controls, boxes, absences, log rows, and missing children", async () => {
    const app = createApp((request) => {
      const { pathname } = new URL(request.url);
      if (request.method === "POST") {
        return Promise.resolve(
          new Response(null, {
            headers: { location: "/items/new?flash=1" },
            status: 302,
          }),
        );
      }
      if (pathname === "/admin/log") {
        return Promise.resolve(
          new Response(
            "<table><tr><td>2026-01-01</td><td>Item &amp; Co created</td></tr></table>",
          ),
        );
      }
      return Promise.resolve(
        new Response(
          '<div class="error">Name required</div><form method="POST" action="/items"><input name="a" value="1"><input name="tag" type="checkbox" value="x" checked><input name="tag" type="checkbox" value="y"><select name="kind"><option value="r">Radio</option><option selected value="s">Select</option></select><select name="blank"><option value="one">One</option></select></form>',
        ),
      );
    });
    expect(
      idFromRedirect(
        {
          headers: new Headers(),
          html: "",
          location: "/admin/questions/42?flash=ok",
          status: 302,
        },
        "/admin/questions",
      ),
    ).toBe(42);
    await expectFlashRefusals(
      app,
      "/items/new",
      "/items/new",
      [[{ a: "" }, "Name required"]],
      "/items",
    );
    const page = await app.get("/items/new");
    expect(checkboxValues(page, "tag")).toEqual({
      all: ["x", "y"],
      checked: ["x"],
    });
    expect(selectedValue(page, "kind")).toBe("s");
    expect(selectedValue(page, "blank")).toBeNull();
    expect(selectChoices(page, "kind")).toEqual([
      ["r", "Radio"],
      ["s", "Select"],
    ]);
    expectBoxes(page.html, { a: "1" });
    expectAbsentAll(page.html, ["Missing A", "Missing B"]);
    expect(await activityLogEntries(app)).toEqual(["Item & Co created"]);

    const childApi = createApi(
      (request) =>
        Promise.resolve(
          request.method === "GET"
            ? new Response('{"item":{"id":1}}', { status: 200 })
            : new Response('{"error":"Child not found"}', { status: 404 }),
        ),
      "k1",
    );
    await expectChildNotFound(childApi, {
      childSegment: "children",
      error: "Child not found",
      foreignChildId: 7,
      otherParentPath: "/items/2",
      parentPath: "/items/1",
      putBody: { text: "Nope" },
    });
  });
});
